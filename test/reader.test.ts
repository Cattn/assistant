import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { T3Reader } from "../src/t3/reader.ts";
import { tempDir } from "./helpers.ts";

const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const setup = () => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const db = new DatabaseSync(join(home, "userdata", "statev2.sqlite"));
  db.exec(`
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, thread_id TEXT, requested_at TEXT);
    CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, run_id TEXT, child_thread_id TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, run_id TEXT, type TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, run_id TEXT, role TEXT, updated_at TEXT);
    INSERT INTO orchestration_v2_projection_runs VALUES ('r1', 'brain', '${at(1)}'), ('r0', 'brain', '${at(0)}');
  `);
  const item = (thread: string, run: string | null, type: string, minute: number, payload = {}) =>
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?)").run(thread, run, type, at(minute), JSON.stringify(payload));
  const helper = (thread: string, run: string | null, child: string, status: string, minute: number) =>
    db.prepare("INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?, ?, ?)").run(thread, run, child, status, at(minute));
  const said = (thread: string, run: string | null, role: string, minute: number) =>
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?)").run(thread, run, role, at(minute));
  const minute = (): number => (new T3Reader(home).activity("r1").at - Date.parse(at(0))) / 60_000;
  return { home, item, helper, said, minute };
};

test("activity is what the turn itself does, not what's sent to it", () => {
  const s = setup();
  assert.equal(s.minute(), 1);
  s.item("brain", "r1", "command_execution", 5);
  s.said("brain", "r1", "assistant", 6);
  assert.equal(s.minute(), 6);
  s.item("brain", "r1", "user_message", 20);
  s.item("brain", "r1", "notification", 21);
  s.item("brain", "r1", "run_interrupt_request", 22);
  s.said("brain", "r1", "user", 23);
  s.item("brain", "r0", "command_execution", 24);
  s.item("elsewhere", "r9", "command_execution", 25);
  assert.equal(s.minute(), 6);
});

test("subagents count, nested ones and ones still open from an earlier turn too", () => {
  const s = setup();
  s.helper("brain", "r1", "child", "running", 2);
  s.item("child", null, "command_execution", 10);
  assert.equal(s.minute(), 10);
  s.helper("child", "c1", "grandchild", "running", 11);
  s.said("grandchild", "g1", "assistant", 15);
  assert.equal(s.minute(), 15);
  s.helper("brain", "r0", "finished", "completed", 3);
  s.item("finished", "f1", "command_execution", 30);
  assert.equal(s.minute(), 15);
  s.helper("brain", "r0", "background", "running", 3);
  s.item("background", "b1", "reasoning", 40);
  assert.equal(s.minute(), 40);
});

test("a subagent out of usage says when it's back", () => {
  const s = setup();
  assert.equal(new T3Reader(s.home).activity("r1").usageBackAt, null);
  s.helper("brain", "r1", "child", "running", 2);
  s.item("child", "c1", "error", 3, { failure: { class: "usage_limit", resetAt: at(300) } });
  assert.equal(new T3Reader(s.home).activity("r1").usageBackAt, Date.parse(at(300)));
});

test("a group is read with every thread in it, icon included, the asked one first", () => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const reader = new T3Reader(home);
  const db = new DatabaseSync(reader.file);
  db.exec("CREATE TABLE orchestration_v2_projection_threads (thread_id, archived_at, deleted_at, payload_json)");
  const group = { id: "g1", name: "Assistant", icon: { kind: "emoji", emoji: "x" } };
  const add = (id: string, payload: object, archived: string | null = null, deleted: string | null = null): void =>
    void db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?)").run(id, archived, deleted, JSON.stringify(payload));
  add("a", { group });
  add("main", { group });
  add("old", { group }, at(1));
  add("gone", { group }, null, at(1));
  add("other", { group: { ...group, id: "g2" } });
  add("alone", { group: null });
  add("plain", {});
  db.close();
  assert.deepEqual(reader.groupOf("main"), ["main", "a", "old"].map((threadId) => ({ threadId, group })));
  assert.deepEqual(reader.groupOf("alone"), []);
  assert.deepEqual(reader.groupOf("plain"), []);
});
