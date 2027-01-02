import { randomUUID } from "node:crypto";
import type { Store } from "../db.ts";
import { errorText } from "../lib/log.ts";

export interface SpendTarget {
  account: string;
  key: string;
}

export interface SpentCall {
  id: string;
  at: number;
  project: string;
  model: string;
  tokens: number;
}

export interface SpendDeps {
  target: SpendTarget;
  project: string;
  model: string;
  store: Pick<Store, "addSpentCall" | "spentModels" | "spentCalls" | "dropSpentCalls" | "dropSpentCallsBefore">;
  hubUrl: () => string | null;
  log: (message: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Rejected {
  index: number;
  reason: string;
}

const batch = 200;
const keptFor = 30 * 86_400_000;
const firstWait = 5 * 60_000;
const longestWait = 6 * 3_600_000;
const refusedCountsAs = 10;
const canBeFixed = new Set(["unknown_account", "unknown_model"]);

const callsUrl = (hub: string): URL => {
  const url = new URL("/v0/management/vertex-spend/calls", hub);
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("the hub's address isn't https");
  return url;
};

const readRejected = (body: unknown, sent: number): Rejected[] => {
  const { added, duplicates, rejected } = (body ?? {}) as { added?: unknown; duplicates?: unknown; rejected?: unknown };
  const fits = Array.isArray(rejected) && rejected.every((entry: Partial<Rejected> | null) => Number.isInteger(entry?.index) && entry!.index! >= 0 && entry!.index! < sent && typeof entry!.reason === "string");
  if (!fits || Number(added) + Number(duplicates) + rejected.length !== sent) throw new Error("the hub's answer can't be read");
  return rejected as Rejected[];
};

export class SpendReporter {
  private readonly deps: SpendDeps;
  private sending = false;
  private failures = 0;
  private nextAt = 0;
  private told = "";

  constructor(deps: SpendDeps) {
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  used(tokens: number): void {
    const { project, model, store } = this.deps;
    store.addSpentCall({ id: randomUUID(), at: this.now(), project, model, tokens });
  }

  async tick(): Promise<void> {
    if (this.sending || this.now() < this.nextAt) return;
    this.sending = true;
    try {
      const problem = await this.flush();
      this.failures = problem ? this.failures + 1 : 0;
      if (problem) this.say(problem);
      else this.told = "";
    } catch (error) {
      this.failures += 1;
      this.say(errorText(error));
    } finally {
      this.sending = false;
      this.nextAt = this.now() + Math.min(longestWait, firstWait * 2 ** Math.max(0, this.failures - 1));
    }
  }

  private say(text: string): void {
    const problem = text.replaceAll(this.deps.target.key, "[key]");
    if (problem !== this.told) this.deps.log(`Couldn't add decision spend to the hub, keeping it for later: ${problem}`);
    this.told = problem;
  }

  private async flush(): Promise<string | null> {
    const { store } = this.deps;
    store.dropSpentCallsBefore(this.now() - keptFor);
    const problems: (string | null)[] = [];
    for (const model of store.spentModels()) problems.push(await this.flushModel(model));
    return problems.find(Boolean) ?? null;
  }

  private async flushModel(model: string): Promise<string | null> {
    const { store, target, log } = this.deps;
    for (;;) {
      const calls = store.spentCalls(model, batch);
      if (!calls.length) return null;
      const rejected = new Map((await this.send(calls)).map(({ index, reason }) => [index, reason]));
      const kept = [...rejected.values()].find((reason) => canBeFixed.has(reason));
      const bad = calls.filter((_call, index) => rejected.has(index) && !canBeFixed.has(rejected.get(index)!));
      if (bad.length) log(`The hub refused ${bad.length} decision calls for good: ${[...new Set(rejected.values())].join(", ")}`);
      store.dropSpentCalls(calls.filter((_call, index) => !canBeFixed.has(rejected.get(index) ?? "")).map((call) => call.id));
      if (kept === "unknown_account") return `the hub has no account called "${target.account}"`;
      if (kept) return `the hub doesn't know the model ${model}`;
      if (calls.length < batch) return null;
    }
  }

  private async send(calls: SpentCall[]): Promise<Rejected[]> {
    const hub = this.deps.hubUrl();
    if (!hub) throw new Error("no usage hub is set up in T3 Code");
    const response = await (this.deps.fetch ?? fetch)(callsUrl(hub), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${this.deps.target.key}`, "content-type": "application/json" },
      body: JSON.stringify({ calls: calls.map((call) => ({ t: new Date(call.at).toISOString(), id: call.id, account: this.deps.target.account, project: call.project, model: call.model, in: call.tokens })) }),
    });
    if (response.status === 401 || response.status === 403) this.failures = refusedCountsAs;
    if (!response.ok) throw new Error(`it answered ${response.status}`);
    return readRejected(await response.json(), calls.length);
  }
}
