import assert from "node:assert/strict";
import { test } from "node:test";
import { ActivityType, Events } from "discord.js";
import { claudeStatus, type UsageHub } from "../src/brain/model.ts";
import { freshHubs, UsageStatus } from "../src/brain/usage-status.ts";
import { fakeDiscord } from "./helpers.ts";

const now = Date.parse("2026-12-29T12:00:00Z");
const hour = 3_600_000;
const iso = (offset: number): string => new Date(now + offset).toISOString();

const account = (session: number, weekly: number, { driver = "claudeAgent", sessionResets = hour as number | null, checked = 0 } = {}): UsageHub["accounts"][number] => ({
  driver, plan: "Max",
  usageLimits: { checkedAt: iso(checked), windows: [
    { kind: "session", usedPercent: session, ...(sessionResets === null ? {} : { resetsAt: iso(sessionResets) }) },
    { kind: "weekly", usedPercent: weekly, resetsAt: iso(48 * hour) },
  ] },
});
const hub = (accounts: UsageHub["accounts"], checked = 0): UsageHub => ({ id: "hub", checkedAt: iso(checked), accounts });

test("the status is one average per window, with reset windows as full and codex left out", () => {
  assert.equal(claudeStatus(hub([account(24, 4), account(0, 96, { sessionResets: null }), account(90, 90, { driver: "codex" })]), now), "claude left: session 88% · weekly 50%");
  assert.equal(claudeStatus(hub([account(80, 10), account(90, 20, { sessionResets: -1_000 })]), now), "claude left: session 60% · weekly 85%");
});

test("maxed out accounts are left out while another still has usage", () => {
  assert.equal(claudeStatus(hub([account(26, 4), account(0, 100)]), now), "claude left: session 74% · weekly 96%");
  assert.equal(claudeStatus(hub([account(100, 40), account(10, 20)]), now), "claude left: session 90% · weekly 80%");
  assert.equal(claudeStatus(hub([account(100, 40, { sessionResets: -1_000 }), account(10, 20)]), now), "claude left: session 95% · weekly 70%");
  assert.equal(claudeStatus(hub([account(0, 100), account(100, 60)]), now), "claude left: session 50% · weekly 20%");
});

test("usage is refreshed before it's read, and still read when that fails", async () => {
  const calls: string[] = [];
  const logged: string[] = [];
  const control = {
    refreshUsage: async () => void calls.push("refresh"),
    usageHubs: async () => { calls.push("read"); return [hub([account(1, 2)])]; },
  };
  assert.equal((await freshHubs(control, (line) => logged.push(line))).length, 1);
  assert.deepEqual(calls, ["refresh", "read"]);
  assert.equal(logged.length, 0);
  const failing = { ...control, refreshUsage: () => Promise.reject(new Error("t3 said no")) };
  assert.equal((await freshHubs(failing, (line) => logged.push(line))).length, 1);
  assert.equal(logged.length, 1);
});

test("old or missing data gives no status", () => {
  const fine = account(10, 10);
  assert.equal(claudeStatus(null, now), null);
  assert.equal(claudeStatus(hub([fine], -3 * hour - 1), now), null);
  assert.equal(claudeStatus({ ...hub([fine]), checkedAt: "" }, now), null);
  assert.equal(claudeStatus(hub([]), now), null);
  assert.equal(claudeStatus(hub([{ driver: "claudeAgent" }]), now), null);
  assert.equal(claudeStatus(hub([account(10, 10, { checked: -4 * hour })]), now), null);
  assert.equal(claudeStatus(hub([fine, account(90, 90, { checked: -4 * hour })]), now), "claude left: session 90% · weekly 90%");
});

test("discord is only updated on a change or a reconnect, and cleared when the hub is gone", async () => {
  const shown: (string | null)[] = [];
  const state = { hub: hub([account(10, 20)]) as UsageHub | null, fail: false };
  const status = new UsageStatus({
    show: (text) => shown.push(text), log: () => undefined,
    hub: async () => {
      if (state.fail) throw new Error("t3 is down");
      return state.hub;
    },
  });
  await status.refresh(false, now);
  await status.refresh(false, now);
  assert.deepEqual(shown, ["claude left: session 90% · weekly 80%"]);
  await status.refresh(true, now);
  assert.equal(shown.length, 2);
  await status.refresh(true, now + 8 * hour);
  assert.equal(shown.at(-1), null);
  await status.refresh(false, now);
  state.hub = null;
  await status.refresh(false, now);
  await status.refresh(false, now);
  assert.deepEqual(shown.slice(2), [null, "claude left: session 90% · weekly 80%", null]);
});

test("while t3 is closed the last numbers stay until they're old, and it's back within a minute", async () => {
  const minute = 60_000;
  const shown: (string | null)[] = [];
  const logged: string[] = [];
  const state = { fail: false, reads: 0, hub: hub([account(10, 20, { sessionResets: 6 * hour })]) };
  const status = new UsageStatus({
    show: (text) => shown.push(text), log: (line) => logged.push(line),
    hub: async () => {
      state.reads += 1;
      if (state.fail) throw new Error("t3 is closed");
      return state.hub;
    },
  });
  await status.tick(now);
  await status.tick(now + minute);
  assert.equal(state.reads, 1);
  state.fail = true;
  await status.tick(now + 5 * minute);
  await status.tick(now + 6 * minute);
  assert.equal(state.reads, 3);
  assert.equal(shown.length, 1);
  await status.tick(now + 3 * hour + 1);
  assert.equal(shown.at(-1), null);
  assert.equal(logged.length, 1);
  state.fail = false;
  state.hub = hub([account(30, 40, { sessionResets: 6 * hour, checked: 3 * hour })], 3 * hour);
  await status.tick(now + 3 * hour + minute);
  assert.equal(shown.at(-1), "claude left: session 70% · weekly 60%");
});

test("reconnecting asks for the status again, and it's set as a custom status", () => {
  const s = fakeDiscord();
  s.gateway.client.emit(Events.ShardReady, 0, undefined);
  s.gateway.client.emit(Events.ShardResume, 0, 0);
  assert.equal(s.connects.length, 2);
  const set: unknown[] = [];
  s.gateway.setStatus("before login");
  s.gateway.client.user = { setPresence: (presence: unknown) => set.push(presence) } as never;
  s.gateway.setStatus("claude left: session 99% · weekly 98%");
  s.gateway.setStatus(null);
  assert.deepEqual(set, [{ activities: [{ name: "claude left: session 99% · weekly 98%", type: ActivityType.Custom }] }, { activities: [] }]);
});
