import type { UsageWindow } from "../brain/model.ts";

export interface LimitWindow extends UsageWindow {
  id: string;
  label: string;
}

export interface LimitAccount {
  driver: string;
  displayName?: string;
  email?: string;
  plan?: string;
  limits: { checkedAt: string; windows: LimitWindow[] };
}

export interface LimitsReport {
  accounts: LimitAccount[];
  quotaSources?: { label: string; checkedAt: string; accounts: { label: string; windows: LimitWindow[] }[] }[];
  notices: string[];
  refreshFailed?: boolean;
}

// T3 shared/usageLimits.ts weights a pool only when every plan has a known capacity.
const codex = new Map([["ChatGPT Plus Subscription", 1], ["ChatGPT Pro 100 Subscription", 5], ["ChatGPT Pro 200 Subscription", 20]]);
const claude = new Map([["Pro", 1], ["Max", 5], ["Ultra", 20]]);
function capacity(account: LimitAccount, kind: string) {
  if (account.driver === "codex" && (kind === "session" || kind === "weekly")) return codex.get(account.plan ?? "");
  if (account.driver === "claudeAgent" && kind === "session") return claude.get(account.plan ?? "");
}

const clamp = (n: number) => Math.max(0, Math.min(100, n));
function reset(w: LimitWindow) {
  const at = Date.parse(w.resetsAt ?? "");
  return Number.isFinite(at) ? at : Infinity;
}
const key = (driver: string, w: LimitWindow) => driver === "codex" && w.id !== "individual" ? w.kind : w.kind + ":" + w.id;

function member(account: LimitAccount, window: LimitWindow, now: number) {
  const { driver, limits } = account;
  const weekly = window.kind === "session" && limits.windows.find(w => w.usedPercent >= 100 &&
    ((driver === "claudeAgent" && w.id === "seven_day") || (driver === "codex" && w.kind === "weekly")));
  let at = reset(window);
  let used = clamp(window.usedPercent);
  let refill = used;
  const length = (window.windowDurationMins ?? 0) * 60000;
  // A blocked session has no independent pace or usable refill until weekly quota returns.
  if (weekly) {
    const end = reset(weekly);
    const cutoff = Math.max(now, Date.parse(limits.checkedAt));
    if (!(at > cutoff && end > cutoff && Number.isFinite(at) && Number.isFinite(end))) {
      at = Infinity;
      refill = 0;
    } else {
      refill = at <= end || used >= 100 ? 100 : 100 - clamp(used);
      if (at <= end || used < 100) at = end;
    }
    used = 100;
  }
  const elapsed = !weekly && length > 0 && Number.isFinite(at) ? Math.max(0, Math.min(1, (length - (at - now)) / length)) : null;
  return { account, window, at, used, refill, elapsed, weight: capacity(account, window.kind) };
}

type Member = ReturnType<typeof member>;

function combine(rows: Member[], now: number) {
  const equal = rows.some(row => row.weight === undefined);
  let total = 0, timed = 0, spent = 0, elapsed = 0, even = 0;
  const values: number[] = [];
  for (const row of rows) {
    const weight = equal ? 1 : row.weight!;
    total += weight;
    values.push(row.used * weight);
    // An account without a clock has no pace, so it counts as being where it should be.
    even += (row.elapsed === null ? row.used : row.elapsed * 100) * weight;
    if (row.elapsed !== null) {
      timed += weight;
      spent += row.used * weight;
      elapsed += row.elapsed * weight;
    }
  }
  // Keep fractional readings stable across changes in reset order.
  let sum = 0, correction = 0;
  for (const value of values.sort((a, b) => a - b)) {
    const next = sum + value;
    correction += sum >= value ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  const gap = spent / timed - elapsed / timed * 100;
  const pace = !timed ? null : gap > 5 ? "Ahead of pace" : gap < -5 ? "Under pace" : "On pace";
  const ideal = !timed ? null : Math.round(100 - clamp(even / total));
  const next = rows.map(row => ({ at: row.at, gain: Math.round(row.refill * (equal ? 1 : row.weight!) / total) }))
    .filter(r => Number.isFinite(r.at) && r.at > now && r.gain > 0).sort((a, b) => a.at - b.at)[0];
  return { left: Math.round(100 - clamp((sum + correction) / total)), pace, ideal, next, rows };
}

function order(driver: string, w: LimitWindow) {
  if (driver === "cursor") {
    const rank = ["totalPercentUsed", "autoPercentUsed", "apiPercentUsed"].indexOf(w.id);
    return rank < 0 ? 3 : rank;
  }
  const kind = ["session", "weekly", "monthly"].indexOf(w.kind);
  const family = driver !== "antigravity" || w.id.startsWith("gemini-") ? 0 : w.id.startsWith("3p-") ? 1 : 2;
  return family * 4 + (kind < 0 ? 3 : kind);
}

export function pool(driver: string, accounts: LimitAccount[], now: number) {
  const members = accounts.map(a => a.limits.windows.map(w => member(a, w, now)));
  const first = members.flat().sort((a, b) => order(driver, a.window) - order(driver, b.window))[0];
  if (!first) return [];
  const primary = key(driver, first.window);
  const sortTime = (rows: Member[]) => rows.find(r => key(driver, r.window) === primary)?.at ?? Infinity;
  const name = (rows: Member[]) => rows[0]?.account.displayName ?? rows[0]?.account.email ?? "";
  members.sort((a, b) => sortTime(a) - sortTime(b) || name(a).localeCompare(name(b)));
  const groups = new Map<string, Member[]>();
  const numbers = new Map<LimitAccount, number>();
  for (const rows of members) {
    for (const row of rows) {
      if (!numbers.has(row.account)) numbers.set(row.account, numbers.size + 1);
      let id = key(driver, row.window);
      if (groups.get(id)?.some(r => r.account === row.account)) id = row.window.kind + ":" + row.window.id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push(row);
    }
  }
  // T3 hides Cursor's overall allowance when the breakdown replaces it.
  if (driver === "cursor") {
    const byId = new Map([...groups.values()].map(rows => [rows[0]!.window.id, rows]));
    const total = byId.get("totalPercentUsed");
    const auto = byId.get("autoPercentUsed");
    if (total && auto && (byId.has("apiPercentUsed") ||
      (groups.size === 2 && total.length === auto.length && total.every((r, i) =>
        r.account === auto[i]?.account && r.used === auto[i]?.used && r.at === auto[i]?.at)))) {
      groups.delete(key(driver, total[0]!.window));
    }
  }
  return [...groups.values()].sort((a, b) => order(driver, a[0]!.window) - order(driver, b[0]!.window))
    .map(rows => ({ ...combine(rows, now), window: rows[0]!.window, numbers }));
}
