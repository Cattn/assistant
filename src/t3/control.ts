import type { LimitsReport } from "./limits.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelChoice, UsageHub } from "../brain/model.ts";
import { exec, onPath } from "../lib/exec.ts";
import { type Handoff, type LinkedEnvironment, type LinkedThread, type MoveChoice, type ThreadSnapshot, toLinkedThread } from "./linked.ts";
import type { ThreadGroup } from "./reader.ts";

export interface SendReceipt {
  runId: string;
  delivery: string;
}

export interface StartOptions {
  project: string;
  title: string;
  message: string;
  choice: ModelChoice;
}

export class T3Refusal extends Error {
  readonly reason: string | null;

  constructor(message: string, reason: string | null) {
    super(message);
    this.reason = reason;
  }
}

const refusal = (name: string, cause: unknown): T3Refusal => {
  const error = Array.isArray(cause) ? (cause as { error?: { reason?: unknown; message?: unknown } }[])[0]?.error : undefined;
  const detail = typeof error?.message === "string" ? error.message : String(JSON.stringify(cause));
  return new T3Refusal(`${name} was rejected: ${detail.slice(0, 300)}`, typeof error?.reason === "string" ? error.reason : null);
};

const parseJson = <T>(output: string): T => {
  const start = output.search(/[[{]/);
  if (start < 0) throw new Error("T3 Code returned no data.");
  return JSON.parse(output.slice(start)) as T;
};

const selection = (choice: ModelChoice) => ({
  instanceId: choice.provider,
  model: choice.model,
  options: choice.options.map((option) => {
    const [id = "", ...rest] = option.split("=");
    const value = rest.join("=");
    return { id, value: value === "true" ? true : value === "false" ? false : value };
  }),
});

const quote = (value: string): string => {
  if (/["%\r\n]/.test(value)) throw new Error("Unsupported character in a T3 argument.");
  return `"${value}"`;
};

// T3's service updates itself, and an older t3 from PATH refuses the database the newer one upgraded.
const servingCli = (t3Home: string): string | undefined => {
  try {
    const { serverVersion } = JSON.parse(readFileSync(join(t3Home, "userdata", "server-runtime.json"), "utf8")) as { serverVersion?: unknown };
    if (typeof serverVersion !== "string" || !/^\d[\w.+-]*$/.test(serverVersion)) return undefined;
    const cli = join(t3Home, "runtime", "versions", serverVersion, "t3");
    return existsSync(cli) ? cli : undefined;
  } catch {
    return undefined;
  }
};

export const cliPath = (t3Home: string): string => {
  const serving = process.platform === "win32" ? undefined : servingCli(t3Home);
  if (serving) return serving;
  const own = join(t3Home, "bin", process.platform === "win32" ? "t3.cmd" : "t3");
  return process.platform === "win32" || existsSync(own) ? own : (onPath(["t3"]) ?? own);
};

export class SignInRefused extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`T3 Code refused a connection ticket (${status}).`);
    this.status = status;
  }
}

type Ask = (tag: string, payload: unknown, name: string, until?: (value: unknown) => boolean, timeoutMs?: number) => Promise<void>;

export const askT3 = ({ origin, token }: { origin: string; token: string }): Ask => async (tag, payload, name, until, timeoutMs = 15_000) => {
  const response = await fetch(new URL("/api/auth/websocket-ticket/rpc", origin), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new SignInRefused(response.status);
  const { ticket } = (await response.json()) as { ticket: string };
  const url = new URL("/ws", origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("orchestrationProtocol", "2");
  url.searchParams.set("wsTicket", ticket);
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url);
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      socket.onclose = null;
      socket.close();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`${name} timed out.`)), timeoutMs);
    socket.onopen = () => socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
    socket.onerror = () => finish(new Error("Lost the connection to T3 Code."));
    socket.onclose = () => finish(new Error("T3 Code closed the connection."));
    const receive = (data: unknown): void => {
      const message = JSON.parse(String(data)) as { _tag: string; requestId?: string; values?: unknown[]; exit?: { _tag: string; cause?: unknown; value?: unknown }; defect?: unknown };
      if (message._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
      else if (message._tag === "Chunk") {
        socket.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
        if (message.values?.some((value) => until?.(value))) finish();
      } else if (message._tag === "Exit") {
        const done = message.exit?._tag === "Success";
        if (done && message.exit?.value != null) until?.(message.exit.value);
        finish(done ? undefined : refusal(name, message.exit?.cause));
      }
      else if (message._tag === "Defect") finish(new Error(`${name} failed: ${JSON.stringify(message.defect).slice(0, 300)}`));
    };
    socket.onmessage = (event) => {
      try {
        receive(event.data);
      } catch {
        finish(new Error(`${name} got an answer that can't be read.`));
      }
    };
  });
};

export const startMove = async (ask: Ask, threadId: string, environmentId: string, projectId?: string): Promise<Handoff> => {
  let handoff: Handoff | undefined;
  await ask("threadHandoff.start", { threadId, environmentId, ...(projectId ? { projectId } : {}) }, "Moving the thread", (value) => {
    handoff = value as Handoff;
    return true;
  }, 90_000);
  if (!handoff) throw new Error("T3 Code sent no answer about the move.");
  return handoff;
};

export const readEnvironment = async (origin: string): Promise<LinkedEnvironment> => {
  const response = await fetch(new URL("/.well-known/t3/environment", origin), { redirect: "error", signal: AbortSignal.timeout(10_000) });
  const { environmentId, label } = (await response.json()) as Partial<LinkedEnvironment>;
  if (!environmentId || !label) throw new Error("That isn't T3 Code.");
  return { environmentId, label };
};

export class T3Control {
  private readonly t3Home: string;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(t3Home: string) {
    this.t3Home = t3Home;
  }

  private cli(args: string[], input = ""): Promise<string> {
    const windows = process.platform === "win32";
    const binary = cliPath(this.t3Home);
    const env = { ...process.env, T3CODE_HOME: this.t3Home };
    return windows
      ? exec([binary, ...args].map(quote).join(" "), [], { shell: true, input, env, timeoutMs: 45_000 })
      : exec(binary, args, { input, env, timeoutMs: 45_000 });
  }

  async send(threadId: string, message: string): Promise<SendReceipt> {
    const receipt = parseJson<SendReceipt>(await this.cli(["thread", "send", "--json", threadId, "-"], message));
    if (!receipt.runId) throw new Error("T3 Code accepted the message without a run id.");
    return receipt;
  }

  async start(options: StartOptions): Promise<{ threadId: string; runId: string | null }> {
    const args = ["thread", "start", "--json", "--title", options.title.replace(/["%\r\n]/g, "'")];
    args.push("--provider", options.choice.provider, "--model", options.choice.model);
    for (const option of options.choice.options) args.push("--option", option);
    args.push(options.project, "-");
    return parseJson(await this.cli(args, options.message));
  }

  async addProject(path: string, title: string): Promise<void> {
    await this.cli(["project", "add", "--title", title, path]);
  }

  steer(threadId: string, queuedRunId: string, targetRunId: string): Promise<void> {
    return this.dispatch({ type: "queued-message.promote-to-steer", threadId, queuedRunId, targetRunId });
  }

  interrupt(threadId: string, runId: string, reason = "Stopped by the Discord bot's watchdog, not by a person"): Promise<void> {
    return this.dispatch({ type: "run.interrupt", threadId, runId, reason });
  }

  forceStop(threadId: string, runId: string): Promise<void> {
    return this.request("orchestration.forceStopThread", { threadId, runId }, "Force stop");
  }

  setModel(threadId: string, choice: ModelChoice): Promise<void> {
    return this.dispatch({ type: "thread.model-selection.set", threadId, modelSelection: selection(choice) });
  }

  async sendFresh(threadId: string, text: string, choice: ModelChoice): Promise<string> {
    const messageId = `message:assistant:${randomUUID()}`;
    await this.dispatch({
      type: "message.dispatch", threadId, messageId, text, attachments: [], createdBy: "system", creationSource: "server",
      modelSelection: selection(choice), freshContext: true, dispatchMode: { type: "start_immediately" },
    });
    return messageId;
  }

  rename(threadId: string, title: string): Promise<void> {
    return this.dispatch({ type: "thread.metadata.update", threadId, title });
  }

  renameGroup(threadId: string, from: ThreadGroup, name: string): Promise<void> {
    return this.dispatch({ type: "thread.group.set", threadId, group: { ...from, name }, expectedGroup: from });
  }

  keepOpen(threadId: string): Promise<void> {
    return this.dispatch({ type: "thread.auto-settle.set", threadId, enabled: false });
  }

  setFullAccess(threadId: string): Promise<void> {
    return this.dispatch({ type: "thread.runtime-mode.set", threadId, runtimeMode: "full-access" });
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const output = await this.cli(["auth", "session", "issue", "--scope", "orchestration:read", "--scope", "orchestration:operate", "--ttl", "12h", "--label", "Discord assistant", "--token-only"]);
    this.token = { value: output.trim(), expiresAt: Date.now() + 12 * 3_600_000 };
    return this.token.value;
  }

  async pairingCode(): Promise<string> {
    const output = await this.cli(["auth", "pairing", "create", "--scope", "orchestration:read", "--ttl", "2m", "--label", "Discord assistant (read only)", "--json"]);
    return parseJson<{ credential: string }>(output).credential;
  }

  origin(): string {
    const runtime = JSON.parse(readFileSync(join(this.t3Home, "userdata", "server-runtime.json"), "utf8")) as { origin: string };
    return runtime.origin;
  }

  private async dispatch(command: Record<string, unknown>): Promise<void> {
    await this.request("orchestration.dispatchCommand", { ...command, commandId: `assistant:${randomUUID()}` }, String(command.type));
  }

  refreshUsage(): Promise<void> {
    return this.request("server.refreshProviders", { limitsOnly: true }, "Refreshing usage");
  }

  async usageLimits(): Promise<LimitsReport> {
    const refreshFailed = await this.refreshUsage().then(() => false, () => true);
    const report = parseJson<LimitsReport>(await this.cli(["usage", "limits"]));
    return { ...report, refreshFailed };
  }

  async usageHubs(): Promise<UsageHub[]> {
    let hubs: UsageHub[] | undefined;
    await this.request("subscribeServerConfig", { usageLimitSources: true }, "Reading usage", (value) => {
      const event = value as { type?: string; config?: { usageLimitSources?: UsageHub[] }; payload?: { sources?: UsageHub[] } };
      hubs = event.type === "usageLimitSourcesUpdated" ? event.payload?.sources : event.config?.usageLimitSources;
      return hubs !== undefined;
    });
    return hubs ?? [];
  }

  async links(): Promise<LinkedEnvironment[]> {
    let links: LinkedEnvironment[] = [];
    await this.request("peerLinks.names", {}, "Listing linked machines", (value) => {
      links = (value as { links: LinkedEnvironment[] }).links;
      return true;
    });
    return links;
  }

  async linkedThread(environmentId: string, threadId: string): Promise<LinkedThread | null> {
    let projection: ThreadSnapshot | undefined;
    try {
      await this.request("peerLinks.subscribeThread", { environmentId, threadId, acceptCompactTurnItems: true, acceptCompactItemBodies: true }, "Reading the linked thread", (value) => {
        const item = value as { kind?: string; projection?: ThreadSnapshot };
        if (item.kind === "snapshot") projection = item.projection;
        return projection !== undefined;
      });
    } catch (error) {
      if (error instanceof T3Refusal && error.reason === "thread_not_found") return null;
      throw error;
    }
    if (!projection) throw new Error("The linked machine sent no thread.");
    return toLinkedThread(projection);
  }

  move(threadId: string, environmentId: string, projectId?: string): Promise<Handoff> {
    return startMove((...args) => this.request(...args), threadId, environmentId, projectId);
  }

  adopt(threadId: string): Promise<void> {
    return this.request("threadHandoff.adopt", { threadId }, "Making it a normal thread here");
  }

  async environmentId(): Promise<string> {
    return (await readEnvironment(this.origin())).environmentId;
  }

  async moveChoices(threadId: string, environmentId: string): Promise<MoveChoice[]> {
    let choices: MoveChoice[] = [];
    await this.request("threadHandoff.options", { threadId }, "Listing projects for the move", (value) => {
      const { options } = value as { options: { environmentId: string; projectChoices?: MoveChoice[] }[] };
      choices = options.find((option) => option.environmentId === environmentId)?.projectChoices ?? [];
      return true;
    }, 30_000);
    return choices;
  }

  private async request(...args: Parameters<Ask>): Promise<void> {
    try {
      await askT3({ origin: this.origin(), token: await this.bearer() })(...args);
    } catch (error) {
      if (error instanceof SignInRefused) this.token = null;
      throw error;
    }
  }
}
