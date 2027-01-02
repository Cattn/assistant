import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { repoRoot } from "../src/config.ts";
import { endpoint, fromGcloud } from "../src/decide/client.ts";
import { fittingNotes } from "../src/decide/notes.ts";
import { decisionSettings } from "../src/decide/settings.ts";
import { saveSecret, saveSetting, secretNames } from "../src/env-file.ts";
import { fakeServer, question, type Reply, says } from "./decide-server.ts";
import { tempDir } from "./helpers.ts";

test("it's off by default, and half a setup stays off with a reason", () => {
  assert.deepEqual(decisionSettings({}).uses, []);
  assert.equal(decisionSettings({ project: "some-project", apiKey: "x".repeat(30) }).uses.length, 0);
  const noProject = decisionSettings({ uses: "all" });
  assert.deepEqual(noProject.uses, []);
  assert.match(noProject.problem!, /DECISION_PROJECT or DECISION_API_KEY/);
  assert.deepEqual(decisionSettings({ uses: "handoff, guests", project: "some-project" }).uses, ["guests", "handoff"]);
  assert.equal(decisionSettings({ uses: "all", project: "some-project" }).uses.length, 2);
  const leftover = decisionSettings({ uses: "events,guests", project: "some-project" });
  assert.deepEqual(leftover.uses, ["guests"]);
  assert.match(leftover.problem!, /^DECISIONS doesn't know "events"\. Use all, or any of guests, handoff/);
  assert.match(decisionSettings({ uses: "events", project: "some-project" }).problem!, /is off\. DECISIONS doesn't know "events"/);
  for (const bad of [{ uses: "everything" }, { uses: "all", location: "evil.example/x" }, { uses: "all", project: "a/../b" }]) {
    const settings = decisionSettings({ project: "some-project", ...bad });
    assert.deepEqual(settings.uses, []);
    assert.match(settings.problem!, /is off/);
  }
});

test("the request goes to google cloud with a sign-in, or to the gemini api with a key", async () => {
  const server = await fakeServer(says({ a: 0.9 }));
  let signIns = 0;
  const cloud = server.client({ signIn: async () => ({ value: `token-that-is-long-enough-${++signIns}`, expiresAt: Date.now() + 60_000 }) });
  assert.equal((await cloud.ask("hi", question))!.answers.a!.noul, 0.9);
  await cloud.ask("hi", question);
  assert.equal(signIns, 1);
  assert.equal(server.asked[0]!.url, "/v1/projects/some-project/locations/global/decisions");
  assert.equal(server.asked[0]!.headers.authorization, "Bearer token-that-is-long-enough-1");
  assert.equal(server.asked[0]!.headers["x-goog-user-project"], "some-project");
  assert.equal(server.asked[0]!.body.model, "gemini-decision-2");
  await server.client({ apiKey: "a-key", signIn: async () => assert.fail("no sign-in with a key") }).ask("hi", question);
  assert.equal(server.asked[2]!.url, "/v1beta/decisions");
  assert.equal(server.asked[2]!.headers["x-goog-api-key"], "a-key");
  assert.equal(server.asked[2]!.headers.authorization, undefined);
  const base = { project: "p", model: "m", apiKey: undefined };
  assert.equal(endpoint({ ...base, location: "eu" }), "https://aiplatform.eu.rep.googleapis.com/v1/projects/p/locations/eu/decisions");
});

test("errors, timeouts, blocks and wrong answers all give nothing, without a retry or a secret in the log", async () => {
  const replies: Reply[] = [
    () => ({ status: 429 }), () => ({ status: 401, raw: "secret-in-body" }), () => ({ raw: "not json" }), () => ({ body: {} }),
    () => ({ body: { prompt_feedback: { block_reason: "safety" } } }), () => ({ body: { answers: { a: { type: "noul", noul: 7, confidence: 1 } } } }),
    () => ({ body: { answers: { a: { type: "choice", choice: "x", confidence: 1 } } } }), (asked) => ({ ...says({ a: 1 })(asked), waitMs: 5_000 }),
  ];
  for (const reply of replies) {
    const server = await fakeServer(reply);
    assert.equal(await server.client({ timeoutMs: reply === replies.at(-1) ? 1_000 : 10_000 }).ask("hi", question), null);
    assert.equal(server.asked.length, 1);
    assert.equal(server.logs.length, 1);
    assert.doesNotMatch(server.logs[0]!, /a-token|secret-in-body/);
  }
  const server = await fakeServer(says({ a: 1 }));
  let tries = 0;
  const signedOut = server.client({ signIn: async () => { tries++; throw new Error("not signed in"); } });
  assert.equal(await signedOut.ask("hi", question), null);
  assert.equal(await signedOut.ask("hi", question), null);
  assert.equal(tries, 1);
  const hanging = server.client({ timeoutMs: 50, signIn: () => new Promise(() => undefined) });
  assert.equal(await hanging.ask("hi", question), null);
  assert.equal(await server.client().ask("x".repeat(30_000), question), null);
  assert.equal(server.asked.length, 0);
});

test("used tokens are reported once per answer, also for one that doesn't fit, and can't break it", async () => {
  const used: number[] = [];
  const good = await fakeServer(says({ a: 1 }));
  await good.client({ used: (tokens) => used.push(tokens) }).ask("hi", question);
  assert.ok(await good.client({ used: () => { throw new Error("no"); } }).ask("hi", question));
  const odd = await fakeServer(() => ({ body: { answers: {}, usage: { total_input_tokens: 7 } } }));
  assert.equal(await odd.client({ used: (tokens) => used.push(tokens) }).ask("hi", question), null);
  const broken = await fakeServer(() => ({ status: 500 }));
  await broken.client({ used: (tokens) => used.push(tokens) }).ask("hi", question);
  assert.deepEqual(used, [100, 7]);
});

test("fitting notes come back best first, several at once, none, or nothing when it can't tell", async () => {
  const notes = [{ name: "shop", about: "the web shop" }, { name: "trip", about: "a trip" }, { name: "bot", about: "the bot" }];
  const two = await fakeServer(says({ note_0: 0.6, note_1: 0.1, note_2: 0.9 }));
  assert.deepEqual((await fittingNotes(two.client(), "the shop bot", notes, "earlier"))!.map((note) => note.name), ["bot", "shop"]);
  assert.deepEqual(await fittingNotes(two.client(), "hi", []), []);
  assert.equal(two.asked.length, 1);
  const none = await fakeServer(says({}));
  assert.deepEqual(await fittingNotes(none.client(), "hi", notes), []);
  const broken = await fakeServer(() => ({ status: 503 }));
  assert.equal(await fittingNotes(broken.client(), "hi", notes), null);
});

test("the key is a secret: saved from a file, checked and never shown", () => {
  const folder = tempDir();
  cpSync(join(repoRoot, ".env.example"), join(folder, ".env.example"));
  const key = `AQ.${"k".repeat(40)}`;
  const file = join(folder, "key");
  writeFileSync(file, `${key}\n`);
  saveSecret(folder, "DECISION_API_KEY", file);
  assert.equal(parseEnv(readFileSync(join(folder, ".env"), "utf8")).DECISION_API_KEY, key);
  assert.ok(secretNames.has("DECISION_API_KEY"));
  for (const [name, value] of [["DECISIONS", "everything"], ["DECISION_LOCATION", "mars"], ["DECISION_PROJECT", "../x"], ["DECISION_API_KEY", "no spaces allowed"]] as const) assert.throws(() => saveSetting(folder, name, value), name);
  saveSetting(folder, "DECISIONS", "guests,handoff");
});

test("a token with something around it is refused, and never logged", async () => {
  const token = `ya29.${"t".repeat(60)}`;
  const server = await fakeServer(says({ a: 1 }));
  for (const output of [`${token}\nUpdates are available`, `WARNING: old version\n${token}`, "", `${token} x`]) {
    const client = server.client({ signIn: () => fromGcloud("auth print-access-token", async () => output) });
    assert.equal(await client.ask("hi", question), null);
  }
  const failing = server.client({ signIn: () => fromGcloud("auth print-access-token", async () => { throw new Error(`exited with 1: ${token}`); }) });
  assert.equal(await failing.ask("hi", question), null);
  assert.equal(server.asked.length, 0);
  assert.equal(server.logs.length, 5);
  assert.ok(!server.logs.join("\n").includes("ya29"));
  assert.ok(await server.client({ signIn: () => fromGcloud("auth print-access-token", async () => `${token}\r\n`) }).ask("hi", question));
});

test("a steady 401 doesn't sign in again on every check", async () => {
  const server = await fakeServer(() => ({ status: 401 }));
  let signIns = 0;
  const client = server.client({ signIn: async () => ({ value: `token-that-is-long-enough-${++signIns}`, expiresAt: Date.now() + 60_000 }) });
  for (let i = 0; i < 4; i++) assert.equal(await client.ask("hi", question), null);
  assert.equal(signIns, 1);
  assert.equal(server.asked.length, 1);
});

test("a choice with a share outside 0 to 1 is refused", async () => {
  const choice = { a: { type: "choice" as const, instructions: "Which?", criteria: { x: "", y: "" } } };
  for (const probabilities of [{ x: 1.2, y: 0 }, { x: 0.9, y: -0.1 }]) {
    const server = await fakeServer(() => ({ body: { answers: { a: { type: "choice", choice: "x", confidence: 0.9, probabilities } } } }));
    assert.equal(await server.client().ask("hi", choice), null);
  }
});
