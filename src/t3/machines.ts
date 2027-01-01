import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { errorText } from "../lib/log.ts";
import type { T3Control } from "./control.ts";
import { type ProjectInfo, stateOf, type ThreadInfo } from "./reader.ts";

export interface MachineThreads {
  threads: ThreadInfo[];
  projects: ProjectInfo[];
  problems: string[];
}

export type CallTool = <T>(tool: string, args: Record<string, unknown>) => Promise<T>;

export interface MachineProvider {
  providerInstanceId: string;
  models: { id: string }[];
  canRunChildTask: boolean;
}

export interface ListedThread {
  threadId: string;
  projectId?: string;
  title: string;
  status: string;
  waitingForInput?: boolean;
  latestRunId?: string | null;
  providerInstanceId?: string;
  model?: string;
  runtimeMode: string;
  createdBy?: string;
  settledAt: string | null;
  settled?: boolean;
  snoozedUntil: string | null;
  movedTo?: unknown;
  relationshipToParent?: string | null;
  pullRequests?: { url?: string; state?: string }[];
  createdAt: string;
  updatedAt: string;
}

const pageSize = 100;
const maxPages = 5;

const toThread = (row: ListedThread, environmentId: string, machine: string): ThreadInfo => ({
  threadId: row.threadId,
  projectId: `${environmentId}/${row.projectId ?? ""}`,
  machine,
  title: row.title,
  state: stateOf({ pending: row.waitingForInput ?? false, runStatus: row.status }),
  settled: row.settled ?? row.settledAt !== null,
  settledAt: row.settledAt,
  snoozed: row.snoozedUntil !== null && Date.parse(row.snoozedUntil) > Date.now(),
  runId: row.latestRunId ?? null,
  runStatus: row.status,
  provider: row.providerInstanceId ?? null,
  model: row.model ?? null,
  runtimeMode: row.runtimeMode,
  createdBy: row.createdBy ?? null,
  updatedAt: row.updatedAt,
  createdAt: row.createdAt,
  prs: (row.pullRequests ?? []).flatMap((pr) => (pr.url ? [{ url: pr.url, state: pr.state ?? "unknown" }] : [])),
});

const pages = async <T>(read: (cursor: number) => Promise<{ rows: T[]; next: number | null }>, enough: (rows: T[]) => boolean = () => false): Promise<T[]> => {
  const all: T[] = [];
  let cursor: number | null = 0;
  for (let page = 0; cursor !== null && page < maxPages; page++) {
    const { rows, next }: { rows: T[]; next: number | null } = await read(cursor);
    all.push(...rows);
    cursor = enough(rows) ? null : next;
  }
  return all;
};

export const readMachines = async (call: CallTool, since: number, only: string | null = null): Promise<MachineThreads> => {
  const { links: all } = await call<{ links: { environmentId: string; label: string; status: string }[] }>("t3_environment_links", {});
  const links = only ? all.filter((link) => link.environmentId === only) : all;
  if (only && !links.length) return { threads: [], projects: [], problems: ["that machine isn't linked anymore"] };
  const found = await Promise.all(links.map(async ({ environmentId, label, status }): Promise<MachineThreads> => {
    if (status !== "reachable") return { threads: [], projects: [], problems: [`${label} ${status === "expired" ? "needs its link renewed in T3 Code" : "isn't answering"}`] };
    try {
      const [projects, threads] = await Promise.all([
        pages(async (cursor) => {
          const page = await call<{ projects: { id: string; title: string; workspaceRoot: string }[]; nextCursor: number | null }>("t3_project_list", { environmentId, cursor, limit: pageSize });
          return { rows: page.projects, next: page.nextCursor };
        }),
        pages(async (cursor) => {
          const page = await call<{ threads: ListedThread[]; nextCursor: number | null }>("t3_thread_list", { environmentId, allProjects: true, cursor, limit: pageSize });
          return { rows: page.threads, next: page.nextCursor };
        }, (rows) => rows.some((row) => Date.parse(row.updatedAt) < since)),
      ]);
      return {
        threads: threads.filter((row) => !row.movedTo && row.relationshipToParent !== "subagent" && Date.parse(row.updatedAt) >= since).map((row) => toThread(row, environmentId, label)),
        projects: projects.map((project) => ({ id: `${environmentId}/${project.id}`, title: project.title, root: project.workspaceRoot })),
        problems: [],
      };
    } catch (error) {
      return { threads: [], projects: [], problems: [`${label}: ${errorText(error).slice(0, 150)}`] };
    }
  }));
  return { threads: found.flatMap((entry) => entry.threads), projects: found.flatMap((entry) => entry.projects), problems: found.flatMap((entry) => entry.problems) };
};

interface SignIn {
  token: string;
  expiresAt: number;
}

class SignInRefused extends Error {}

// T3 Code only lists threads on linked machines for agents and outside apps, so this signs in as an outside app that can only read.
export class Machines {
  private readonly control: Pick<T3Control, "links" | "pairingCode" | "origin">;
  private readonly file: string;

  constructor(control: Pick<T3Control, "links" | "pairingCode" | "origin">, dataDir: string) {
    this.control = control;
    this.file = join(dataDir, "t3-read-token");
  }

  async read(since: number, only: string | null = null): Promise<MachineThreads> {
    try {
      if (!(await this.control.links()).length) return { threads: [], projects: [], problems: [] };
      return await this.signedIn((call) => readMachines(call, since, only));
    } catch (error) {
      return { threads: [], projects: [], problems: [`linked machines: ${errorText(error).slice(0, 200)}`] };
    }
  }

  async providers(environmentId: string | null): Promise<MachineProvider[]> {
    return (await this.signedIn((call) => call<{ providers: MachineProvider[] }>("orchestrator_capabilities", environmentId ? { environmentId } : {}))).providers;
  }

  private async signedIn<T>(work: (call: CallTool) => Promise<T>): Promise<T> {
    try {
      return await this.session(work);
    } catch (error) {
      if (!(error instanceof SignInRefused)) throw error;
      rmSync(this.file, { force: true });
      return this.session(work);
    }
  }

  private async token(): Promise<string> {
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as SignIn;
      if (saved.expiresAt > Date.now() + 60_000) return saved.token;
    }
    const signIn = await this.signIn();
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(signIn), { mode: 0o600 });
    return signIn.token;
  }

  private async post<T>(path: string, body: Record<string, unknown>, form = false): Promise<T> {
    const response = await fetch(new URL(path, this.control.origin()), {
      method: "POST",
      headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json" },
      body: form ? new URLSearchParams(body as Record<string, string>) : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`T3 Code refused the bot's read-only sign-in (${response.status}).`);
    return (await response.json()) as T;
  }

  private async signIn(): Promise<SignIn> {
    const resource = new URL("/mcp", this.control.origin()).href;
    const redirect_uri = "http://127.0.0.1/signed-in";
    const { client_id } = await this.post<{ client_id: string }>("/oauth/mcp/register", { client_name: "Discord assistant (read only)", redirect_uris: [redirect_uri] });
    const code_verifier = randomBytes(32).toString("base64url");
    const authorization = { client_id, redirect_uri, response_type: "code", code_challenge: createHash("sha256").update(code_verifier).digest("base64url"), code_challenge_method: "S256", resource };
    const decision = { _tag: "pairing-code", access: "read-only", code: await this.control.pairingCode() };
    const { redirectTo } = await this.post<{ redirectTo: string }>("/oauth/mcp/decision", { authorization, decision });
    const code = new URL(redirectTo).searchParams.get("code");
    if (!code) throw new Error("T3 Code didn't accept the bot's read-only sign-in.");
    const issued = await this.post<{ access_token: string; expires_in: number }>("/oauth/mcp/token", { grant_type: "authorization_code", code, redirect_uri, client_id, code_verifier, resource }, true);
    return { token: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1_000 };
  }

  private async session<T>(work: (call: CallTool) => Promise<T>): Promise<T> {
    const token = await this.token();
    const url = new URL("/mcp", this.control.origin());
    let id = 0;
    let session: Record<string, string> = {};
    const headers = (): Record<string, string> => ({ "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, ...session });
    const send = async (method: string, params?: unknown, notify = false): Promise<unknown> => {
      const response = await fetch(url, {
        method: "POST", headers: headers(), signal: AbortSignal.timeout(25_000),
        body: JSON.stringify({ jsonrpc: "2.0", method, ...(notify ? {} : { id: ++id }), ...(params ? { params } : {}) }),
      });
      if (response.status === 401) throw new SignInRefused("T3 Code no longer accepts the bot's read-only sign-in.");
      if (!response.ok) throw new Error(`T3 Code answered with ${response.status}.`);
      const found = response.headers.get("mcp-session-id");
      if (found) session = { "mcp-session-id": found, "mcp-protocol-version": "2025-06-18" };
      const text = await response.text();
      if (notify) return null;
      const answers = text.trimStart().startsWith("{") ? [text] : text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5));
      const answer = answers.map((line) => JSON.parse(line) as { result?: unknown; error?: { message?: string } }).find((entry) => entry.result !== undefined || entry.error);
      if (!answer || answer.error) throw new Error(answer?.error?.message ?? "T3 Code sent no answer.");
      return answer.result;
    };
    await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "discord-assistant", version: "0" } });
    try {
      await send("notifications/initialized", undefined, true);
      return await work(async <R>(name: string, args: Record<string, unknown>): Promise<R> => {
        const result = (await send("tools/call", { name, arguments: args })) as { isError?: boolean; structuredContent?: R; content?: { text?: string }[] };
        if (!result.isError && result.structuredContent) return result.structuredContent;
        const text = result.content?.[0]?.text ?? "";
        throw new Error(/"message":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? (text || `${name} failed.`));
      });
    } finally {
      await fetch(url, { method: "DELETE", headers: headers(), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
    }
  }
}
