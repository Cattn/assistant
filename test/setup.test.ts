import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { usageText } from "../src/commands.ts";
import { repoRoot } from "../src/config.ts";
import { exec } from "../src/lib/exec.ts";
import { recordScreen, shotScreen } from "../src/media.ts";
import { Memory } from "../src/memory.ts";
import { checkSetup } from "../src/setup.ts";
import { t3Warnings, testedVersion } from "../src/t3/compat.ts";
import { T3Reader } from "../src/t3/reader.ts";
import { fakeDiscord, ownerId, tempDir } from "./helpers.ts";

test("the owner's rules are never overwritten, always given and kept in git", async () => {
  const home = tempDir();
  const memory = new Memory(home);
  const values = { owner: "Robin", ownerId, cli: "x" };
  await memory.scaffold(values);
  const file = join(home, "OWNER.md");
  assert.match(readFileSync(file, "utf8"), /nothing here yet/);
  writeFileSync(file, "always talk like a pirate\n");
  await memory.scaffold(values);
  assert.equal(readFileSync(file, "utf8"), "always talk like a pirate\n");
  assert.deepEqual(memory.lint(), []);
  assert.match(memory.context(), /<owner_rules file="OWNER\.md">\nalways talk like a pirate\n<\/owner_rules>/);
  assert.match(readFileSync(join(home, "CLAUDE.md"), "utf8"), /^@OWNER\.md$/m);
  assert.match(readFileSync(join(home, "AGENTS.md"), "utf8"), /safety rules in this file always win/);
  assert.match(readFileSync(join(home, "AGENTS.md"), "utf8"), /only Robin \(`<@100000000000000001>`\) and trusted people/);
  await memory.commit();
  assert.match(execFileSync("git", ["ls-files"], { cwd: home, encoding: "utf8" }), /^OWNER\.md$/m);
  rmSync(file);
  await memory.commit();
  assert.doesNotMatch(memory.context(), /owner_rules/);
});

test("a home folder from before OWNER.md gets one and keeps the rest", async () => {
  const home = tempDir();
  mkdirSync(join(home, "memory"));
  writeFileSync(join(home, "memory", "goals.md"), "# goals\n\n- mine\n");
  await new Memory(home).scaffold({ owner: "Robin", cli: "x" });
  assert.ok(existsSync(join(home, "OWNER.md")));
  assert.match(readFileSync(join(home, "memory", "goals.md"), "utf8"), /- mine/);
});

test("the assistant only hears about upload when it's set up", async () => {
  const home = tempDir();
  const memory = new Memory(home);
  const rules = (): string => readFileSync(join(home, "AGENTS.md"), "utf8");
  await memory.scaffold({ owner: "Robin", cli: "x", upload: "" });
  assert.doesNotMatch(rules(), /upload|\{\{/i);
  assert.doesNotMatch(usageText(false), /upload/i);
  await memory.scaffold({ owner: "Robin", cli: "x", upload: "on" });
  assert.match(rules(), /^- for a file too big for discord, `upload FILE.*only when Robin asks for it/m);
  assert.doesNotMatch(rules(), /\{\{/);
  assert.match(usageText(true), /upload FILE/);
  const { run } = fakeDiscord();
  await assert.rejects(run("upload", "a.mp4"), (error: Error) => /^Unknown command "upload"/.test(error.message) && !/upload FILE/.test(error.message));
});

test("startup says what's missing", async () => {
  const folder = tempDir();
  const nowhere = join(folder, "nope");
  const guest = { model: "m", claudeHome: folder, perPersonPer10Min: 1, perHour: 1 };
  assert.deepEqual(await checkSetup({ t3Home: folder, guest, upload: null, uploadUnfinished: false }, async () => true), { missing: [], warnings: [] });
  const bad = await checkSetup({ t3Home: nowhere, guest: { ...guest, claudeHome: nowhere }, upload: null, uploadUnfinished: true }, async () => false);
  assert.match(bad.missing.join("\n"), /Git isn't installed[\s\S]*Install T3 Code/);
  assert.match(bad.warnings.join("\n"), /gh auth login[\s\S]*GUEST_CLAUDE_HOME[\s\S]*UPLOAD_HOST/);
});

test("a missing program or folder is named", async () => {
  await assert.rejects(exec("surely-not-a-program", []), /surely-not-a-program isn't installed/);
  await assert.rejects(exec(process.execPath, ["-v"], { cwd: join(tempDir(), "gone") }), /gone doesn't exist/);
  await assert.rejects(exec(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 300 }), /timed out/);
});

test("another t3 version or database layout is pointed out", () => {
  const home = tempDir();
  const reader = new T3Reader(home);
  mkdirSync(join(home, "userdata"));
  mkdirSync(join(home, "bin"));
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    assert.match(t3Warnings(home, reader).join("\n"), /command isn't at[\s\S]*no database/);
  } finally {
    process.env.PATH = path;
  }
  writeFileSync(join(home, "bin", process.platform === "win32" ? "t3.cmd" : "t3"), "");
  const runtime = (serverVersion: string): void => writeFileSync(join(home, "userdata", "server-runtime.json"), JSON.stringify({ serverVersion }));
  runtime(testedVersion);
  const db = new DatabaseSync(reader.file);
  db.exec(`
    CREATE TABLE projection_projects (project_id, title, workspace_root, deleted_at, archived_at);
    CREATE TABLE orchestration_v2_projection_threads (thread_id, project_id, title, runtime_mode, created_at, updated_at, deleted_at, archived_at, payload_json);
    CREATE TABLE orchestration_v2_projection_runs (run_id, thread_id, ordinal, status, requested_at, payload_json);
    CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id, status);
    CREATE TABLE orchestration_v2_projection_messages (message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json);
    CREATE TABLE orchestration_v2_projection_turn_items (thread_id, run_id, ordinal, type, status, updated_at, payload_json);
    CREATE TABLE orchestration_v2_projection_subagents (thread_id, run_id, child_thread_id, status, updated_at);
  `);
  assert.deepEqual(t3Warnings(home, reader), []);
  runtime("9.9.9");
  assert.match(t3Warnings(home, reader).join("\n"), /T3 Code is 9\.9\.9, but this bot was tested with 0\.1\.18/);
  db.exec("ALTER TABLE projection_projects DROP COLUMN workspace_root; DROP TABLE orchestration_v2_projection_subagents");
  db.close();
  assert.match(t3Warnings(home, reader).at(-1)!, /Missing: projection_projects\.workspace_root, orchestration_v2_projection_subagents$/);
});

test("parts that don't work on a system say so", async () => {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...real, value: "linux" });
  try {
    await assert.rejects(shotScreen(tempDir()), /only works on Windows/);
    await assert.rejects(recordScreen(tempDir(), 1), /only works on Windows/);
  } finally {
    Object.defineProperty(process, "platform", real);
  }
  const fake = `data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})`;
  const result = spawnSync(process.execPath, ["--import", fake, join(repoRoot, "scripts", "service.ts"), "status"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /only works on Windows and Linux/);
});
