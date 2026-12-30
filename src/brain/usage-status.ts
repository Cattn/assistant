import { errorText } from "../lib/log.ts";
import type { T3Control } from "../t3/control.ts";
import { claudeStatus, type UsageHub } from "./model.ts";

const refreshEvery = 5 * 60_000;

export const freshHubs = async (control: Pick<T3Control, "refreshUsage" | "usageHubs">, log: (message: string) => void): Promise<UsageHub[]> => {
  const failed = await control.refreshUsage().then(() => null, errorText);
  const hubs = await control.usageHubs();
  if (failed) log(`Couldn't refresh usage, using what T3 already has: ${failed}`);
  return hubs;
};

export interface UsageStatusDeps {
  hub: () => Promise<UsageHub | null>;
  show: (text: string | null) => void;
  log: (message: string) => void;
}

export class UsageStatus {
  private readonly deps: UsageStatusDeps;
  private shown: string | null = null;
  private known: UsageHub | null = null;
  private failing = false;
  private readAt = 0;

  constructor(deps: UsageStatusDeps) {
    this.deps = deps;
  }

  async tick(now?: number): Promise<void> {
    if (this.failing || (now ?? Date.now()) - this.readAt >= refreshEvery) await this.refresh(false, now);
  }

  async refresh(reconnected = false, now?: number): Promise<void> {
    try {
      this.known = await this.deps.hub();
      this.readAt = now ?? Date.now();
      this.failing = false;
    } catch (error) {
      if (!this.failing) this.deps.log(`Couldn't read usage, trying again every minute: ${errorText(error)}`);
      this.failing = true;
    }
    const text = claudeStatus(this.known, now ?? Date.now());
    if (text === this.shown && !reconnected) return;
    this.deps.show(text);
    this.shown = text;
  }
}
