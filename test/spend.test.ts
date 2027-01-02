import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { repoRoot, spendTarget } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { DecisionClient } from "../src/decide/client.ts";
import { SpendReporter } from "../src/decide/spend.ts";
import { usageHubUrl } from "../src/t3/settings.ts";
import { tempDir } from "./helpers.ts";

interface Sent { id: string; account: string; project: string; model: string; in: number; t: string }

const day = 86_400_000;

const setup = ({ account = "first", model = "some-model", store = new Store(":memory:") } = {}) => {
  const hub = { mode: "up" as "up" | "down" | "lost" | "refused" | "junk", booked: new Map<string, Sent>(), requests: [] as Sent[][], reject: (_call: Sent): string | null => null };
  const state = { now: Date.parse("2027-01-02T12:00:00Z"), logged: [] as string[], url: "https://hub.test:1" as string | null };
  const send = async (url: URL, init: RequestInit): Promise<Response> => {
    if (hub.mode === "down") throw new Error("connect ECONNREFUSED");
    if (hub.mode === "refused") return new Response("no", { status: 401 });
    assert.equal(String(url), "https://hub.test:1/v0/management/vertex-spend/calls");
    assert.equal((init.headers as Record<string, string>).authorization, "Bearer hub-key");
    const { calls } = JSON.parse(String(init.body)) as { calls: Sent[] };
    hub.requests.push(calls);
    const result = { added: 0, duplicates: 0, rejected: [] as { index: number; reason: string }[] };
    for (const [index, call] of calls.entries()) {
      const reason = hub.reject(call);
      if (reason) result.rejected.push({ index, reason });
      else if (hub.booked.has(call.id)) result.duplicates += 1;
      else {
        hub.booked.set(call.id, call);
        result.added += 1;
      }
    }
    if (hub.mode === "lost") throw new Error("the answer got lost");
    return hub.mode === "junk" ? Response.json({ hello: 1 }) : Response.json(result);
  };
  const reporter = new SpendReporter({
    target: { account, key: "hub-key" }, project: "some-project", model, store,
    hubUrl: () => state.url, log: (line) => state.logged.push(line), fetch: send as typeof fetch, now: () => state.now,
  });
  const left = (): number => store.spentModels().reduce((sum, name) => sum + store.spentCalls(name, 10_000).length, 0);
  return { hub, state, store, reporter, left };
};

test("it's off unless both the account and the key are set", () => {
  assert.equal(spendTarget(undefined, undefined), null);
  assert.equal(spendTarget("first", undefined), null);
  assert.equal(spendTarget(undefined, "key"), null);
  assert.deepEqual(spendTarget("first", "key"), { account: "first", key: "key" });
  const check = `const { config } = await import(${JSON.stringify(pathToFileURL(join(repoRoot, "src", "config.ts")).href)}); console.log(JSON.stringify([config.spend, process.env.VERTEX_SPEND_KEY ?? null]));`;
  const run = (env: Record<string, string>) => JSON.parse(spawnSync(process.execPath, ["--input-type=module", "-e", check], { encoding: "utf8", env: { ...process.env, VERTEX_SPEND_ACCOUNT: "", VERTEX_SPEND_KEY: "", ...env } }).stdout);
  assert.deepEqual(run({}), [null, null]);
  assert.deepEqual(run({ VERTEX_SPEND_ACCOUNT: "first", VERTEX_SPEND_KEY: "key" }), [{ account: "first", key: "key" }, null]);
});

test("finished calls go out in batches with the account, project, model and tokens", async () => {
  const { hub, reporter, left } = setup();
  for (let index = 0; index < 450; index++) reporter.used(100 + index);
  assert.equal(hub.requests.length, 0);
  await reporter.tick();
  assert.deepEqual(hub.requests.map((calls) => calls.length), [200, 200, 50]);
  const { id, ...call } = [...hub.booked.values()].find((entry) => entry.in === 100)!;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(call, { t: "2027-01-02T12:00:00.000Z", account: "first", project: "some-project", model: "some-model", in: 100 });
  assert.equal(hub.booked.size, 450);
  assert.equal(left(), 0);
});

test("a lost answer is sent again with the same ids, so nothing counts twice", async () => {
  const { hub, state, store, reporter, left } = setup();
  reporter.used(10);
  reporter.used(20);
  hub.mode = "lost";
  await reporter.tick();
  assert.equal(left(), 2);
  hub.mode = "up";
  const restarted = setup({ store });
  restarted.hub.booked = hub.booked;
  await restarted.reporter.tick();
  assert.deepEqual(restarted.hub.requests[0], hub.requests[0]);
  assert.equal(hub.booked.size, 2);
  assert.equal(left(), 0);
  state.now += day;
  await reporter.tick();
  assert.equal(hub.requests.length, 1);
});

test("a dead hub keeps the calls, logs once and is asked less and less", async () => {
  const { hub, state, reporter, left } = setup();
  let tries = 0;
  reporter.used(10);
  for (const mode of ["down", "junk"] as const) {
    hub.mode = mode;
    for (let minute = 0; minute < 24 * 60; minute++) {
      const before = state.logged.length + hub.requests.length;
      state.now += 60_000;
      await reporter.tick();
      tries += state.logged.length + hub.requests.length > before ? 1 : 0;
    }
  }
  assert.equal(state.logged.length, 2);
  assert.ok(tries < 12);
  assert.equal(left(), 1);
  hub.mode = "up";
  state.now += day;
  await reporter.tick();
  assert.equal(left(), 0);
  assert.equal(hub.booked.size, 1);
});

test("a refused key waits for hours, so the hub never locks this computer out", async () => {
  const { hub, state, reporter } = setup();
  hub.mode = "refused";
  reporter.used(10);
  await reporter.tick();
  hub.mode = "up";
  state.now += 5 * 3_600_000;
  await reporter.tick();
  assert.equal(hub.requests.length, 0);
  state.now += 3_600_000;
  await reporter.tick();
  assert.equal(hub.requests.length, 1);
  assert.ok(!state.logged.join().includes("hub-key"));
});

test("an account the hub doesn't know is said clearly, and the calls go out once the name is fixed", async () => {
  const { hub, state, store, reporter, left } = setup({ account: "typo" });
  hub.reject = (call) => (call.account === "second" ? null : "unknown_account");
  reporter.used(10);
  await reporter.tick();
  assert.match(state.logged.join(), /no account called "typo"/);
  assert.equal(hub.booked.size, 0);
  assert.equal(left(), 1);
  const fixed = setup({ account: "second", store });
  fixed.hub.reject = hub.reject;
  await fixed.reporter.tick();
  assert.deepEqual([...fixed.hub.booked.values()].map((call) => call.account), ["second"]);
  assert.equal(left(), 0);
});

test("calls refused for good or too old are dropped, and an unknown model doesn't hold up the rest", async () => {
  const { hub, state, store, reporter, left } = setup();
  setup({ store, model: "another-model" }).reporter.used(5);
  hub.reject = (call) => (call.model === "another-model" ? "unknown_model" : call.in === 11 ? "bad_tokens" : null);
  reporter.used(11);
  reporter.used(12);
  await reporter.tick();
  assert.deepEqual([...hub.booked.values()].map((call) => call.in), [12]);
  assert.match(state.logged.join("\n"), /refused 1 decision calls for good: bad_tokens/);
  assert.match(state.logged.join("\n"), /doesn't know the model another-model/);
  assert.equal(left(), 1);
  state.now += 31 * day;
  await reporter.tick();
  assert.equal(left(), 0);
});

test("the key only goes to the chosen hub, over https", async () => {
  const { hub, state, reporter, left } = setup();
  reporter.used(10);
  for (const url of [null, "http://hub.test:1"]) {
    state.url = url;
    await reporter.tick();
    state.now += day;
  }
  assert.equal(hub.requests.length, 0);
  assert.equal(left(), 1);
  const home = tempDir();
  assert.equal(usageHubUrl(home, undefined), null);
  mkdirSync(join(home, "userdata"));
  writeFileSync(join(home, "userdata", "settings.json"), JSON.stringify({ usageLimitSources: { off: { url: "https://off", enabled: false }, one: { url: "https://one" }, two: { url: "https://two" } } }));
  assert.equal(usageHubUrl(home, undefined), "https://one");
  assert.equal(usageHubUrl(home, "two"), "https://two");
  assert.equal(usageHubUrl(home, "off"), null);
});

test("a dead hub or a broken queue never changes a decision", async () => {
  const { hub, reporter, left } = setup();
  hub.mode = "down";
  const settings = { project: "some-project", location: "global", model: "some-model", apiKey: undefined };
  const google = async (): Promise<Response> => Response.json({ answers: { fine: { type: "noul", noul: 0.9, confidence: 0.9 } }, usage: { total_input_tokens: 321 } });
  const ask = (used?: (tokens: number) => void) => new DecisionClient({ settings, log: () => undefined, fetch: google as typeof fetch, signIn: async () => ({ value: "made-up-token-".repeat(3), expiresAt: Date.now() + 60_000 }), ...(used ? { used } : {}) })
    .ask("hi", { fine: { type: "noul", instructions: "fine?" } });
  const plain = await ask();
  const tracked = await ask((tokens) => reporter.used(tokens));
  const broken = await ask(() => { throw new Error("disk full"); });
  assert.equal(plain?.tokens, 321);
  assert.deepEqual(tracked?.answers, plain?.answers);
  assert.deepEqual(broken?.answers, plain?.answers);
  await reporter.tick();
  assert.equal(left(), 1);
});

test("the key never ends up in the log, not even when fetch quotes it in an error", async () => {
  const logged: string[] = [];
  const store = new Store(":memory:");
  const key = "hub-key-with-a-\u4e2d";
  const reporter = new SpendReporter({ target: { account: "first", key }, project: "some-project", model: "some-model", store, hubUrl: () => "http://127.0.0.1:1", log: (line) => logged.push(line) });
  reporter.used(10);
  await reporter.tick();
  assert.equal(logged.length, 1);
  assert.ok(!logged[0]!.includes("hub-key"), logged[0]);
  assert.equal(store.spentCalls("some-model", 10).length, 1);
});
