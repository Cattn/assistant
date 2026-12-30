import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { defaults, repoRoot } from "../src/config.ts";
import { saveSecret, saveSetting } from "../src/env-file.ts";
import { suggest, suggestionText } from "../src/suggest.ts";
import { type T3Use, T3Reader } from "../src/t3/reader.ts";
import { readT3Settings, type T3Settings } from "../src/t3/settings.ts";
import { tempDir } from "./helpers.ts";

const fakeToken = `${"x".repeat(24)}.${"y".repeat(6)}.${"z".repeat(30)}`;

const folder = (): string => {
  const path = tempDir();
  cpSync(join(repoRoot, ".env.example"), join(path, ".env.example"));
  return path;
};
const saved = (path: string) => parseEnv(readFileSync(join(path, ".env"), "utf8"));

test("settings are saved one at a time and read back the same", () => {
  const path = folder();
  for (const name of ["Sam", "Sam O'Neil", "sam # 1", "sam \"the\" one", "$& sam"]) {
    saveSetting(path, "OWNER_NAME", name);
    assert.equal(saved(path).OWNER_NAME, name);
  }
  saveSetting(path, "BRAIN_SPARE", "codex:some-model:reasoningEffort=medium");
  saveSetting(path, "BRAIN_SPARE", "");
  assert.equal(saved(path).BRAIN_SPARE, "");
  assert.equal(readFileSync(join(path, ".env"), "utf8").match(/^OWNER_NAME=/gm)?.length, 1);
  assert.deepEqual(Object.keys(saved(path)).sort(), Object.keys(parseEnv(readFileSync(join(path, ".env.example"), "utf8"))).sort());
  writeFileSync(join(path, ".env"), "API_PORT=1\r\nOWNER_ID=\r\n");
  saveSetting(path, "DIGEST_MINUTES", "60");
  assert.deepEqual({ ...saved(path) }, { API_PORT: "1", OWNER_ID: "", DIGEST_MINUTES: "60" });
});

test("wrong settings are refused", () => {
  const path = folder();
  for (const [name, value] of [["OWNER_ID", "sam"], ["DIGEST_MINUTES", "often"], ["BRAIN_DEFAULT", "opus"], ["NOPE", "1"], ["toString", "1"], ["OWNER_NAME", "a\nDISCORD_TOKEN=b"]] as const) {
    assert.throws(() => saveSetting(path, name, value), name);
  }
});

test("a secret goes from its file into .env and is never shown", () => {
  const path = folder();
  const file = join(path, "secret file");
  writeFileSync(file, `\uFEFF${fakeToken}\r\n`);
  saveSecret(path, "DISCORD_TOKEN", file);
  assert.equal(saved(path).DISCORD_TOKEN, fakeToken);
  writeFileSync(file, "hunter2-wrong");
  assert.throws(() => saveSecret(path, "DISCORD_TOKEN", file), (error: Error) => /bot token/.test(error.message) && !error.message.includes("hunter2"));
  assert.throws(() => saveSecret(path, "OWNER_NAME", file), /isn't a secret/);
  const run = (...args: string[]) => spawnSync(process.execPath, [join(repoRoot, "scripts", "setup.ts"), ...args], {
    encoding: "utf8", env: { ...process.env, DISCORD_TOKEN: fakeToken, OWNER_ID: "1", T3CODE_HOME: join(path, "none"), HOME_DIR: path, DATA_DIR: path, API_PORT: "1" },
  });
  const refused = run("set", "DISCORD_TOKEN", fakeToken);
  assert.equal(refused.status, 1);
  const checked = run("check");
  assert.equal(checked.status, 1);
  assert.match(checked.stdout, /OWNER_ID isn't a Discord user ID/);
  assert.match(checked.stdout, /bot: not running/);
  for (const result of [refused, checked]) assert.ok(!(result.stdout + result.stderr).includes(fakeToken));
});

const use = (values: Partial<T3Use> = {}): T3Use => ({ turns: 100, threads: 9, projects: 3, days: 10, startedByUser: 20, threadsAtOnce: 2, projectsAtOnce: 2, models: [], ...values });
const claude = { provider: "claudeAgent", model: "big", effort: "high", turns: 60 };
const codex = { provider: "work", model: "other", effort: "low", turns: 40 };
const settings: T3Settings = { providers: [{ id: "work", driver: "codex", enabled: true }], hubs: ["home"], autoResume: true };
const pick = (month: T3Use | null, week: T3Use | null, from: T3Settings | null) => Object.fromEntries(suggest({ month, week, settings: from, defaults }).map(({ name, value }) => [name, value]));

test("suggestions follow what's used, and fall back to the defaults", () => {
  const both = pick(use({ models: [claude, codex] }), use({ models: [codex, { ...claude, model: "newer" }] }), settings);
  assert.equal(both.BRAIN_DEFAULT, "claudeAgent:newer:effort=medium");
  assert.equal(both.BRAIN_SPARE, "work:other:reasoningEffort=medium");
  assert.equal(pick(use({ models: [claude, codex] }), use({ turns: 3, models: [codex] }), settings).BRAIN_DEFAULT, "claudeAgent:big:effort=medium");
  assert.equal(pick(use({ models: [claude, codex] }), null, { ...settings, hubs: [] }).BRAIN_SPARE, "");
  const off = { ...settings, providers: [...settings.providers, { id: "claudeAgent", driver: "claudeAgent", enabled: false }] };
  assert.equal(pick(use({ models: [claude, codex] }), null, off).BRAIN_DEFAULT, "work:other:reasoningEffort=medium");
  assert.equal(pick(use({ startedByUser: 200 }), null, settings).DIGEST_MINUTES, "60");
  const fresh = pick(null, null, null);
  assert.equal(fresh.BRAIN_DEFAULT, defaults.brain);
  assert.equal(fresh.BRAIN_SPARE, "");
  assert.match(suggestionText({ month: null, week: null, settings: null, defaults }), /no turns yet/);
});

test("t3 use is counted without subagents, titles or keys", () => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const reader = new T3Reader(home);
  const db = new DatabaseSync(reader.file);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id, project_id, title, created_at, payload_json);
    CREATE TABLE orchestration_v2_projection_runs (run_id, thread_id, status, requested_at, completed_at, payload_json);
  `);
  const at = (hour: number): string => new Date(Date.UTC(2026, 0, 2, hour)).toISOString();
  const thread = (id: string, project: string, relation: string | null = null): void =>
    void db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, 'a private title', ?, ?)").run(id, project, at(1), JSON.stringify({ createdBy: "user", lineage: { relationshipToParent: relation } }));
  const turn = (id: string, from: number, to: number | null, model: string, effort: string, status = "completed"): void =>
    void db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES ('r', ?, ?, ?, ?, ?)").run(id, status, at(from), to === null ? null : at(to), JSON.stringify({ modelSelection: { instanceId: "claudeAgent", model, options: [{ id: "fastMode", value: false }, { id: "effort", value: effort }] } }));
  thread("a", "one");
  thread("b", "two");
  thread("c", "two");
  thread("sub", "two", "subagent");
  turn("a", 2, 5, "big", "high");
  turn("a", 5, 6, "big", "medium");
  turn("a", 7, 8, "big", "medium");
  turn("b", 3, 4, "small", "low");
  turn("c", 3, 5, "big", "medium");
  turn("c", 6, null, "big", "medium", "cancelled");
  turn("sub", 2, 9, "small", "low");
  db.close();
  assert.deepEqual(reader.use(0), {
    turns: 5, threads: 3, projects: 2, days: new Set([2, 3, 5, 7].map((hour) => new Date(at(hour)).toDateString())).size, startedByUser: 3, threadsAtOnce: 3, projectsAtOnce: 2,
    models: [{ provider: "claudeAgent", model: "big", effort: "medium", turns: 4 }, { provider: "claudeAgent", model: "small", effort: "low", turns: 1 }],
  });
  assert.equal(reader.use(Date.now()).turns, 0);
  writeFileSync(join(home, "userdata", "settings.json"), JSON.stringify({
    providerInstances: { work: { driver: "codex", config: { launchArgs: "hunter2" } }, claudeAgent: { enabled: false } },
    usageLimitSources: { home: { kind: "x", managementKey: "hunter2" }, old: { enabled: false } }, autoResumeLimitedThreads: false,
  }));
  assert.deepEqual(readT3Settings(home), {
    providers: [{ id: "work", driver: "codex", enabled: true }, { id: "claudeAgent", driver: "claudeAgent", enabled: false }], hubs: ["home"], autoResume: false,
  });
  const text = suggestionText({ month: reader.use(0), week: null, settings: readT3Settings(home), defaults });
  assert.doesNotMatch(text, /hunter2|private title/);
  assert.equal(readT3Settings(tempDir()), null);
});
