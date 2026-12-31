import assert from "node:assert/strict";
import { test } from "node:test";
import { usageMessages } from "../src/discord/usage.ts";
import { pool, type LimitAccount } from "../src/t3/limits.ts";

const now = Date.parse("2026-12-01T12:00Z");
const iso = (hours: number) => new Date(now + hours * 3600000).toISOString();
const account = (usedPercent: number, plan?: string, driver = "codex"): LimitAccount => ({
  driver, plan, limits: { checkedAt: iso(0), windows: [
    { id: "primary", label: "Session", kind: "session", usedPercent, resetsAt: iso(2), windowDurationMins: 300 },
  ] },
});

test("plan weights, Codex slot aliases and unknown plan fallback", () => {
  const a = account(90, "ChatGPT Plus Subscription");
  const b = account(30, "ChatGPT Pro 100 Subscription");
  b.limits.windows[0]!.id = "secondary";
  const [p] = pool("codex", [a, b], now);
  assert.equal(p?.left, 60);
  assert.equal(p?.pace, "Under pace");
  assert.equal(p?.next?.gain, 15);
  b.plan = undefined;
  assert.equal(pool("codex", [a, b], now)[0]?.pace, "On pace");
  b.limits.windows[0]!.resetsAt = undefined;
  assert.equal(pool("codex", [a, b], now)[0]?.pace, "Ahead of pace");
});

test("weekly exhaustion hides session availability and delays its refill", () => {
  const a = account(20);
  a.limits.windows.push({ id: "secondary", label: "Weekly", kind: "weekly", usedPercent: 100, resetsAt: iso(10) });
  const [p] = pool("codex", [a], now);
  assert.equal(p?.left, 0);
  assert.equal(p?.pace, null);
  assert.deepEqual(p?.next, { at: Date.parse(iso(10)), gain: 100 });
});

test("stale, expired and missing clocks preserve readings without promising a refill", () => {
  const a = account(20, undefined, "newDriver");
  a.limits.checkedAt = iso(-4);
  a.limits.windows[0]!.resetsAt = iso(-1);
  a.limits.windows.push({ id: "second", kind: "session", label: "Other", usedPercent: 15 });
  const text = JSON.stringify(usageMessages({ accounts: [a], notices: [] }, now));
  assert.match(text, /80% left.*resets now.*stale.*Other.*85% left/);
  assert.doesNotMatch(text, /\+|NaN/);
});

test("private labels, notices, empty results and HTTP quotas", () => {
  const a = account(10);
  a.email = "test@example.org";
  const b = account(80);
  b.displayName = "**evil** <@123> @everyone";
  const text = JSON.stringify(usageMessages({ accounts: [a, b], notices: ["Office: secret detail"], refreshFailed: true,
    quotaSources: [{ label: "Extra", checkedAt: iso(0), accounts: [{ label: "Budget", windows: a.limits.windows }] }] }, now));
  assert.match(text, /TE/);
  assert.match(text, /Budget.*Refresh failed.*Office/);
  assert.doesNotMatch(text, /@|secret detail|\*\*evil/);
  assert.match(JSON.stringify(usageMessages({ accounts: [], notices: [] })), /No limits/);
});

test("all accounts survive Discord pagination", () => {
  const accounts = Array.from({ length: 400 }, (_, i) => ({ ...account(10, undefined, "driver" + i % 13), displayName: "Row-" + i }));
  const messages = usageMessages({ accounts, notices: [] }, now);
  assert.ok(messages.length > 1);
  assert.equal(JSON.stringify(messages).match(/Row-/g)?.length, 400);
  for (const embeds of messages) {
    assert.ok(embeds.length <= 10);
    assert.ok(embeds.every(e => e.description!.length <= 4096));
    assert.ok(embeds.reduce((n, e) => n + e.title!.length + e.description!.length + (e.footer?.text.length ?? 0), 0) <= 6000);
  }
});

test("Cursor suppresses a redundant total and keeps the model breakdown", () => {
  const a = account(25, undefined, "cursor");
  const w = a.limits.windows[0]!;
  w.id = "totalPercentUsed";
  a.limits.windows.push({ ...w, id: "autoPercentUsed" });
  const ids = () => pool("cursor", [a], now).map(p => p.window.id);
  assert.deepEqual(ids(), ["autoPercentUsed"]);
  w.usedPercent = 30;
  assert.deepEqual(ids(), ["totalPercentUsed", "autoPercentUsed"]);
  a.limits.windows.push({ ...w, id: "apiPercentUsed" });
  assert.deepEqual(ids(), ["autoPercentUsed", "apiPercentUsed"]);
});

test("blank names fall back to initials and out-of-range balances stay bounded", () => {
  const a = account(110);
  a.email = "test@example.org";
  a.displayName = "  ";
  const text = JSON.stringify(usageMessages({ accounts: [a], notices: [] }, now));
  assert.match(text, /\+100%.*TE.*\*\*0%/);
});
