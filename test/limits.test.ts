import { Events, type Interaction } from "discord.js";
import { registerSlash } from "../src/discord/slash.ts";
import { fakeDiscord, ownerId, strangerId } from "./helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { usageMessages, usageSuggestions } from "../src/discord/usage.ts";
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
  assert.equal(p?.ideal, 40);
  assert.match(JSON.stringify(usageMessages({ accounts: [a, b], notices: [] }, now)), /Under pace • Ideal 40%/);
  b.plan = undefined;
  assert.equal(pool("codex", [a, b], now)[0]?.pace, "On pace");
  b.limits.windows[0]!.resetsAt = undefined;
  const [mixed] = pool("codex", [a, b], now);
  assert.deepEqual([mixed?.pace, mixed?.left, mixed?.ideal], ["Ahead of pace", 40, 55]);
});

test("weekly exhaustion hides session availability and delays its refill", () => {
  const a = account(20);
  a.limits.windows.push({ id: "secondary", label: "Weekly", kind: "weekly", usedPercent: 100, resetsAt: iso(10) });
  const [p] = pool("codex", [a], now);
  assert.equal(p?.left, 0);
  assert.equal(p?.pace, null);
  assert.equal(p?.ideal, null);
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
  b.displayName = "`**bold**`";
  assert.doesNotMatch(JSON.stringify(usageMessages({ accounts: [b], notices: [] }, now)), /\*\*bold/);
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

test("more than five accounts share one heading, with the bars on more lines", () => {
  const many = (n: number) => usageMessages({ accounts: Array.from({ length: n }, (_, i) => ({ ...account(i), displayName: "Row-" + i })), notices: [] }, now)[0]![0]!.description!.split("\n");
  const seven = many(7);
  assert.equal(seven.filter(line => line.includes("% left")).length, 1);
  assert.match(seven[2]!, /^`1.* 5[^ ]*`$/);
  assert.match(seven[3]!, /^`6[^ ]* 7[^ ]*`$/);
  assert.equal(seven.filter(line => line.includes("Row-")).length, 7);
  const long = many(45);
  assert.equal(long.filter(line => line.includes("% left")).length, 1);
  assert.equal(long.filter(line => line.includes("continued")).length, 2);
  assert.equal(long.filter(line => line.includes("Row-")).length, 45);
  assert.ok(long.join("\n").length <= 4096);
});

test("business accounts are bold", () => {
  const who = (email: string, plan?: string) => ({ ...account(10, plan), email });
  const accounts = [who("cat@gmail.com", "ChatGPT Plus Subscription"), who("cow@gmail.com", "ChatGPT Business Subscription"), who("rat@gmail.com")];
  const rows = usageMessages({ accounts, notices: [] }, now)[0]![0]!.description!.split("\n").filter(line => line.includes("**90%**"));
  assert.deepEqual(rows.map(line => line.slice(4).split("  **90%")[0]).sort(), ["**CG**", "CG", "RG"]);
  const footer = (shown: LimitAccount[]) => usageMessages({ accounts: shown, notices: [] }, now).at(-1)!.at(-1)!.footer!.text;
  assert.match(footer(accounts), /BOLD = business/);
  assert.doesNotMatch(footer([accounts[0]!]), /BOLD/);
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

const report = {
  accounts: [account(12), account(60, undefined, "claudeAgent"), account(20), account(40, undefined, "antigravity"), account(30, undefined, "otherAI")],
  notices: ["Home: Codex did not answer", "Office: Claude did not answer", "Unknown: timeout"],
  refreshFailed: true,
};

test("provider selection keeps the full card, matching warnings and refresh status", () => {
  const full = usageMessages(report, now).flat();
  for (const [query, title] of [[" OpenAI ", "Codex"], ["ANTHROPIC", "Claude"], ["Google", "Antigravity"], ["otherai", "OtherAI"], ["clAUde", "Claude"]] as const) {
    const cards = usageMessages(report, now, query).flat();
    assert.equal(cards.length, 2);
    assert.deepEqual(cards[0], full.find(c => c.title === title));
    const warnings = cards[1]!.description!;
    assert.match(warnings, /Refresh failed/);
    assert.equal(warnings.includes("Home"), title === "Codex");
    assert.equal(warnings.includes("Office"), title === "Claude");
    assert.doesNotMatch(warnings, /Unknown/);
  }
  const unknown = usageMessages(report, now, "**bad** <@123>").flat()[0]!;
  assert.equal(unknown.title, "Unknown provider");
  assert.doesNotMatch(unknown.description!, /@|\*\*bad/);
  assert.match(unknown.description!, /Codex, Claude, Antigravity, OtherAI/);
});

test("suggestions expire, support aliases and respect Discord's choice limit", () => {
  const suggest = usageSuggestions(report, now);
  assert.deepEqual(suggest("ope", now), [{ name: "Codex", value: "Codex" }]);
  assert.deepEqual(suggest("", now + 31 * 60000), []);
  const many = Array.from({ length: 35 }, (_, i) => account(10, undefined, "driver" + i));
  assert.equal(usageSuggestions({ accounts: many, notices: [] })("").length, 25);
  assert.match(JSON.stringify(usageMessages({ accounts: many, notices: [] }, now, "missing")), /Driver34/);
});

test("only the owner can autocomplete and typing a provider works with a cold cache", async () => {
  const { gateway, store } = fakeDiscord();
  let reads = 0;
  await registerSlash({
    gateway, store, ownerId, log: assert.fail, usage: async () => { reads++; return report; },
    threads: async () => "", machines: async () => [], activity: async () => "", watchers: () => "",
    status: () => "", fresh: async () => {}, leadTags: () => [], forumReady: async () => {},
  });
  const send = (user: string, autocomplete: boolean) => new Promise<unknown>(resolve => {
    gateway.client.emit(Events.InteractionCreate, {
      user: { id: user }, commandName: "usage", options: { getFocused: () => "goog", getString: () => "anthropic" },
      isAutocomplete: () => autocomplete, isStringSelectMenu: () => false, isButton: () => false,
      isChatInputCommand: () => true, respond: resolve, deferReply: async () => {}, editReply: resolve,
    } as unknown as Interaction);
  });
  assert.deepEqual(await send(ownerId, true), []);
  assert.match(JSON.stringify(await send(ownerId, false)), /"title":"Claude"/);
  assert.deepEqual(await send(strangerId, true), []);
  assert.deepEqual(await send(ownerId, true), [{ name: "Antigravity", value: "Antigravity" }]);
  assert.equal(reads, 1);
});
