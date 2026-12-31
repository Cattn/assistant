import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

interface Reply {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
}

interface Waiting {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

export interface Page {
  open: (html: string) => Promise<void>;
  run: <T>(script: string) => Promise<T>;
  shoot: (width: number, height: number, scale: number) => Promise<Buffer>;
}

const flags = [
  "--headless", "--remote-debugging-pipe", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check", "--mute-audio", "--disable-dev-shm-usage",
  "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps",
  "--force-color-profile=srgb", "--font-render-hinting=none", "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=127.0.0.1:9", "--proxy-bypass-list=<-loopback>",
];

const removeFolder = (folder: string): Promise<void> => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);

const within = (work: Promise<void>, ms: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([work.then(() => true), new Promise<boolean>((resolve) => (timer = setTimeout(resolve, ms, false)))]).finally(() => clearTimeout(timer));
};

export const withPage = async <T>(program: string, work: (page: Page) => Promise<T>, timeoutMs = 45_000): Promise<T> => {
  const profile = mkdtempSync(join(tmpdir(), "assistant-chart-"));
  const child = spawn(program, [...flags, `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], windowsHide: true });
  const [toBrowser, fromBrowser] = [child.stdio[3] as Writable, child.stdio[4] as Readable];
  const waiting = new Map<number, Waiting>();
  let next = 1;
  let session: string | undefined;
  let stderr = "";
  let rest = Buffer.alloc(0);

  const failAll = (error: Error): void => {
    for (const entry of waiting.values()) entry.reject(error);
    waiting.clear();
  };
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const broken = new Promise<never>((_resolve, reject) => {
    const stop = (message: string): void => {
      const error = new Error(message);
      failAll(error);
      reject(error);
    };
    child.once("error", (error) => stop(`The browser didn't start: ${error.message}`));
    child.once("exit", (code) => stop(`The browser stopped (${code}). ${stderr.trim().split("\n").slice(-3).join(" ")}`.trim()));
  });
  broken.catch(() => undefined);

  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const id = next++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      toBrowser.write(`${JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) })}\0`);
    });
  };

  const receive = (reply: Reply): void => {
    if (reply.method === "Fetch.requestPaused") {
      void send("Fetch.failRequest", { requestId: reply.params!.requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
      return;
    }
    const entry = reply.id === undefined ? undefined : waiting.get(reply.id);
    if (!entry) return;
    waiting.delete(reply.id!);
    if (reply.error) entry.reject(new Error(reply.error.message));
    else entry.resolve(reply.result ?? {});
  };

  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-4_000)));
  toBrowser.on("error", () => undefined);
  fromBrowser.on("error", () => undefined);
  fromBrowser.on("data", (chunk: Buffer) => {
    rest = Buffer.concat([rest, chunk]);
    for (let end = rest.indexOf(0); end >= 0; end = rest.indexOf(0)) {
      const reply = JSON.parse(rest.subarray(0, end).toString("utf8")) as Reply;
      rest = rest.subarray(end + 1);
      receive(reply);
    }
  });

  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Drawing the picture took too long. Make it smaller or simpler.")), timeoutMs);
  });

  const draw = async (): Promise<T> => {
    const target = await send("Target.createTarget", { url: "about:blank" });
    const attached = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    session = attached.sessionId as string;
    await send("Page.enable");
    await send("Emulation.setScriptExecutionDisabled", { value: true });
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    const tree = await send("Page.getFrameTree");
    const frameId = (tree.frameTree as { frame: { id: string } }).frame.id;
    return work({
      open: async (html) => void (await send("Page.setDocumentContent", { frameId, html })),
      run: async <R>(script: string): Promise<R> => {
        const reply = await send("Runtime.evaluate", { expression: script, awaitPromise: true, returnByValue: true });
        const failure = reply.exceptionDetails as { text: string; exception?: { description?: string } } | undefined;
        if (failure) throw new Error(failure.exception?.description ?? failure.text);
        return (reply.result as { value: R }).value;
      },
      shoot: async (width, height, scale) => {
        await send("Emulation.setDeviceMetricsOverride", { width: Math.ceil(width), height: Math.ceil(height), deviceScaleFactor: scale, mobile: false });
        const reply = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 }, captureBeyondViewport: true });
        return Buffer.from(reply.data as string, "base64");
      },
    });
  };

  try {
    return await Promise.race([draw(), broken, late]);
  } finally {
    clearTimeout(timer);
    session = undefined;
    void send("Browser.close").catch(() => undefined);
    if (!(await within(closed, 2_000))) {
      child.kill("SIGKILL");
      await within(closed, 2_000);
    }
    failAll(new Error("The browser was closed."));
    await removeFolder(profile);
  }
};
