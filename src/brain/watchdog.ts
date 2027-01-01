import type { BrainStore, Turn } from "../db.ts";
import { errorText } from "../lib/log.ts";
import type { T3Control } from "../t3/control.ts";
import type { T3Reader } from "../t3/reader.ts";

const sleepGap = 30_000;
const lookEvery = 60_000;
const stopGrace = 2 * 60_000;
const usageGrace = 10 * 60_000;

export type TurnHealth = "fine" | "stopping" | "unstoppable";

interface Cut {
  runId: string;
  step: "asked" | "forced" | "told";
}

interface Seen {
  activity: number;
  quietSince: number;
  lookedAt: number;
}

export interface WatchdogDeps {
  store: BrainStore;
  reader: Pick<T3Reader, "activity">;
  control: Pick<T3Control, "interrupt" | "forceStop">;
  limitMs: number;
  log: (message: string) => void;
}

export class Watchdog {
  private readonly deps: WatchdogDeps;
  private readonly seen = new Map<string, Seen>();
  private lastTick = 0;
  private awake = 0;
  private steppedAt: number | null = null;
  private lastError = "";

  constructor(deps: WatchdogDeps) {
    this.deps = deps;
  }

  private get cut(): Cut | null {
    return JSON.parse(this.deps.store.get("brain.cut") ?? "null") as Cut | null;
  }

  private set cut(cut: Cut | null) {
    this.steppedAt = cut ? this.awake : null;
    this.deps.store.set("brain.cut", cut ? JSON.stringify(cut) : null);
  }

  get stopping(): boolean {
    return this.cut !== null;
  }

  tick(now: number): void {
    const passed = now - this.lastTick;
    if (this.lastTick && passed > 0 && passed <= sleepGap) this.awake += passed;
    this.lastTick = now;
    const { cut } = this;
    if (cut && !this.deps.store.turns().some((turn) => turn.run_id === cut.runId)) this.cut = null;
  }

  ended(runId: string): boolean {
    this.seen.delete(runId);
    if (this.cut?.runId !== runId) return false;
    this.cut = null;
    return true;
  }

  async check(turn: Turn, now: number): Promise<TurnHealth> {
    const { cut } = this;
    if (cut) return cut.runId === turn.run_id ? this.press(cut, turn) : "fine";
    if (this.deps.limitMs <= 0 || !this.isStuck(turn.run_id, now)) return "fine";
    this.deps.log(`Turn ${turn.run_id} showed no activity for ${Math.round(this.deps.limitMs / 60_000)}m, stopping it`);
    this.cut = { runId: turn.run_id, step: "asked" };
    await this.deps.control.interrupt(turn.thread_id, turn.run_id).catch((error) => this.deps.log(`Couldn't stop the stuck turn: ${errorText(error)}`));
    return "stopping";
  }

  private isStuck(runId: string, now: number): boolean {
    const seen = this.seen.get(runId);
    if (seen && this.awake - seen.lookedAt < lookEvery) return false;
    const latest = this.look(runId, now);
    if (!seen || latest === null || latest > seen.activity) {
      this.seen.set(runId, { activity: latest ?? seen?.activity ?? 0, quietSince: this.awake, lookedAt: this.awake });
      return false;
    }
    seen.lookedAt = this.awake;
    return this.awake - seen.quietSince >= this.deps.limitMs;
  }

  private look(runId: string, now: number): number | null {
    try {
      const { at, usageBackAt } = this.deps.reader.activity(runId);
      this.lastError = "";
      return usageBackAt !== null && now < usageBackAt + usageGrace ? null : at;
    } catch (error) {
      const text = errorText(error);
      if (text !== this.lastError) this.deps.log(`Couldn't check whether a turn is stuck: ${text}`);
      this.lastError = text;
      return null;
    }
  }

  private async press(cut: Cut, turn: Turn): Promise<TurnHealth> {
    this.steppedAt ??= this.awake;
    if (cut.step === "told" || this.awake - this.steppedAt < stopGrace) return "stopping";
    if (cut.step === "forced") {
      this.cut = { ...cut, step: "told" };
      return "unstoppable";
    }
    this.cut = { ...cut, step: "forced" };
    this.deps.log("T3 didn't stop the stuck turn, force stopping its processes");
    await this.deps.control.forceStop(turn.thread_id, turn.run_id).catch((error) => this.deps.log(`Couldn't force stop the stuck turn: ${errorText(error)}`));
    return "stopping";
  }
}
