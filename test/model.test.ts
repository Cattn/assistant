import assert from "node:assert/strict";
import { test } from "node:test";
import { behindPace, describeUsage, parseChoice, pickModel, poolStatus, type UsageHub } from "../src/brain/model.ts";

const now = Date.parse("2026-12-24T05:31:43Z");
const week = 10_080;

const account = (driver: string, session: number, weekly: number, resetsAt: string) => ({
  driver,
  usageLimits: { checkedAt: new Date(now).toISOString(), windows: [
    { kind: "session", usedPercent: session, resetsAt: "2026-12-24T08:00:00Z", windowDurationMins: 300 },
    { kind: "weekly", usedPercent: weekly, resetsAt, windowDurationMins: week },
  ] },
});

const hub = (accounts: UsageHub["accounts"], checkedAt = new Date(now).toISOString()): UsageHub => ({ id: "hub", checkedAt, accounts });
const claude = account("claudeAgent", 8, 30, "2026-12-29T18:00:00Z");
const midweek = "2026-12-27T17:31:43Z";

test("pace compares time passed with usage", () => {
  assert.equal(Math.round(behindPace({ kind: "weekly", usedPercent: 10, resetsAt: midweek, windowDurationMins: week }, now)!), 40);
  assert.equal(behindPace({ kind: "weekly", usedPercent: 90, resetsAt: "2026-12-24T05:00:00Z", windowDurationMins: week }, now), 0);
  assert.equal(behindPace({ kind: "weekly", usedPercent: 0, windowDurationMins: week }, now), null);
});

test("readings from several accounts keep the default", () => {
  const real = hub([
    account("claudeAgent", 100, 57, "2026-12-27T03:00:00Z"), claude, account("claudeAgent", 43, 6, "2026-12-31T01:00:00Z"),
    account("codex", 5, 95, "2026-12-26T22:01:42Z"), account("codex", 51, 46, "2026-12-27T00:11:44Z"),
  ]);
  assert.deepEqual({ ...poolStatus(real, "claudeAgent", now), behind: 0 }, { accounts: 3, usable: 2, behind: 0 });
  assert.equal(pickModel(real, "default", 20, now).use, "default");
  assert.match(describeUsage(real, now), /codex 2: session 51%.*weekly 46% \(14 behind pace\)/);
});

test("codex far behind pace switches to astra, and sticks until the gap halves", () => {
  const spare = (used: number) => hub([claude, account("codex", 5, used, midweek)]);
  assert.equal(pickModel(spare(10), "default", 20, now).use, "spare");
  assert.equal(pickModel(spare(35), "default", 20, now).use, "default");
  assert.equal(pickModel(spare(35), "spare", 20, now).use, "spare");
  assert.equal(pickModel(spare(45), "spare", 20, now).use, "default");
});

test("maxed out pools force a switch either way", () => {
  const claudeFull = account("claudeAgent", 100, 50, midweek);
  assert.deepEqual([pickModel(hub([claudeFull, account("codex", 5, 60, midweek)]), "default", 20, now)].map(({ use, urgent }) => [use, urgent]), [["spare", true]]);
  assert.deepEqual([pickModel(hub([claude, account("codex", 100, 5, midweek)]), "spare", 20, now)].map(({ use, urgent }) => [use, urgent]), [["default", true]]);
  assert.equal(pickModel(hub([claudeFull, account("codex", 100, 5, midweek)]), "default", 20, now).use, "default");
});

test("missing or stale data falls back to the default", () => {
  assert.equal(pickModel(null, "spare", 20, now).use, "default");
  assert.equal(pickModel(hub([account("codex", 0, 0, midweek)], "2026-12-23T05:00:00Z"), "spare", 20, now).use, "default");
});

test("model settings are validated", () => {
  assert.deepEqual(parseChoice("a:b:effort=medium"), { provider: "a", model: "b", options: ["effort=medium"] });
  assert.throws(() => parseChoice("just-a-model"));
});
