import { ago } from "../lib/time.ts";

export interface UsageWindow {
  kind: string;
  usedPercent: number;
  resetsAt?: string;
  windowDurationMins?: number;
}

export interface UsageAccount {
  driver: string;
  plan?: string;
  usageLimits?: { checkedAt: string; windows: UsageWindow[] };
}

export interface UsageHub {
  id: string;
  checkedAt: string;
  accounts: UsageAccount[];
}

export interface ModelChoice {
  provider: string;
  model: string;
  options: string[];
}

export interface PoolStatus {
  accounts: number;
  usable: number;
  behind: number | null;
}

export interface Pick {
  use: "default" | "spare";
  urgent: boolean;
  reason: string;
}

const staleAfter = 3 * 3_600_000;
const full = 97;

export const parseChoice = (value: string): ModelChoice => {
  const [provider, model, ...options] = value.split(":").map((part) => part.trim());
  if (!provider || !model || options.some((option) => !/^\w+=.+$/.test(option))) throw new Error(`"${value}" should look like provider:model:option=value.`);
  return { provider, model, options };
};

export const namedChoices = (value: string): Record<string, ModelChoice> => Object.fromEntries(value.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
  const at = part.indexOf("=");
  const name = part.slice(0, at).trim();
  if (at < 1 || name.includes(":") || name.length > 20) throw new Error(`"${part}" should look like name=provider:model:option=value, with a name up to 20 characters.`);
  return [name, parseChoice(part.slice(at + 1))];
}));

const isReset = (window: UsageWindow, now: number): boolean => window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now;

const isFull = (window: UsageWindow, now: number): boolean => !isReset(window, now) && window.usedPercent >= full;

export const behindPace = (window: UsageWindow, now: number): number | null => {
  if (!window.resetsAt || !window.windowDurationMins) return null;
  if (isReset(window, now)) return 0;
  const length = window.windowDurationMins * 60_000;
  const elapsed = Math.min(1, Math.max(0, 1 - (Date.parse(window.resetsAt) - now) / length)) * 100;
  return elapsed - window.usedPercent;
};

export const poolStatus = (hub: UsageHub, driver: string, now = Date.now()): PoolStatus => {
  const accounts = hub.accounts.filter((account) => account.driver === driver && account.usageLimits?.windows.length);
  const paces = accounts.flatMap((account) => {
    const weekly = account.usageLimits!.windows.find((window) => window.kind === "weekly");
    const pace = weekly ? behindPace(weekly, now) : null;
    return pace === null ? [] : [pace];
  });
  return {
    accounts: accounts.length,
    usable: accounts.filter((account) => !account.usageLimits!.windows.some((window) => isFull(window, now))).length,
    behind: paces.length ? paces.reduce((sum, pace) => sum + pace, 0) / paces.length : null,
  };
};

export const pickModel = (hub: UsageHub | null, current: "default" | "spare", threshold: number, now = Date.now()): Pick => {
  if (!hub) return { use: "default", urgent: false, reason: "no usage data from the hub" };
  if (now - Date.parse(hub.checkedAt) > staleAfter) return { use: "default", urgent: false, reason: `hub data is stale (${ago(hub.checkedAt, now)})` };
  const claude = poolStatus(hub, "claudeAgent", now);
  const codex = poolStatus(hub, "codex", now);
  const pace = codex.behind === null ? "unknown pace" : `${Math.abs(Math.round(codex.behind))} points ${codex.behind >= 0 ? "behind" : "ahead of"} pace`;
  if (claude.accounts && !claude.usable && codex.usable) return { use: "spare", urgent: current === "default", reason: "every claude account is maxed out" };
  if (!codex.usable) return { use: "default", urgent: current === "spare", reason: codex.accounts ? "every codex account is maxed out" : "no codex accounts on the hub" };
  const needed = current === "spare" ? threshold / 2 : threshold;
  return codex.behind !== null && codex.behind >= needed
    ? { use: "spare", urgent: false, reason: `codex is ${pace}` }
    : { use: "default", urgent: false, reason: `codex is ${pace}` };
};

const isStale = (checkedAt: string, now: number): boolean => !(now - Date.parse(checkedAt) <= staleAfter);

export const claudeStatus = (hub: UsageHub | null, now = Date.now()): string | null => {
  if (!hub || isStale(hub.checkedAt, now)) return null;
  const limits = hub.accounts.flatMap((account) => (account.driver === "claudeAgent" && account.usageLimits && !isStale(account.usageLimits.checkedAt, now) ? [account.usageLimits] : []));
  const usable = limits.filter(({ windows }) => !windows.some((window) => isFull(window, now)));
  const average = (kind: string): number | null => {
    const used = (usable.length ? usable : limits).flatMap(({ windows }) => windows.filter((window) => window.kind === kind).slice(0, 1).map((window) => (isReset(window, now) ? 0 : window.usedPercent)));
    return used.length ? Math.max(0, 100 - Math.round(used.reduce((sum, percent) => sum + percent, 0) / used.length)) : null;
  };
  const [session, weekly] = [average("session"), average("weekly")];
  return session === null || weekly === null ? null : `claude left: session ${session}% · weekly ${weekly}%`;
};

export const describeUsage = (hub: UsageHub, now = Date.now()): string => {
  const names: Record<string, string> = { claudeAgent: "claude", codex: "codex" };
  const lines = Object.entries(Object.groupBy(hub.accounts, (account) => account.driver)).flatMap(([driver, accounts]) =>
    (accounts ?? []).map((account, index) => {
      const windows = account.usageLimits?.windows.map((window) => {
        const pace = window.kind === "weekly" ? behindPace(window, now) : null;
        const resets = window.resetsAt ? Math.max(0, Math.round((Date.parse(window.resetsAt) - now) / 3_600_000)) : null;
        return `${window.kind} ${isReset(window, now) ? 0 : Math.round(window.usedPercent)}%${pace === null ? "" : ` (${Math.abs(Math.round(pace))} ${pace >= 0 ? "behind" : "ahead of"} pace)`}${resets === null ? "" : `, resets in ${resets}h`}`;
      });
      return `- ${names[driver] ?? driver} ${index + 1}: ${windows?.length ? windows.join(" · ") : "no data"}`;
    }));
  return [`usage from the hub, checked ${ago(hub.checkedAt, now)}:`, ...lines].join("\n");
};
