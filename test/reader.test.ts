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

test("a compact turn is seen while it's queued or running, and compactions wherever they happened", () => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const reader = new T3Reader(home);
  const db = new DatabaseSync(reader.file);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_runs (run_id, thread_id, status, payload_json);
    CREATE TABLE orchestration_v2_projection_messages (message_id, payload_json);
    CREATE TABLE orchestration_v2_projection_turn_items (thread_id, type, status, updated_at, payload_json);
    INSERT INTO orchestration_v2_projection_messages VALUES ('m1', '{"text":"what does /compact do"}'), ('m2', '{"text":" /Compact "}');
    INSERT INTO orchestration_v2_projection_runs VALUES ('r1', 't', 'running', '{"userMessageId":"m1"}'), ('r2', 't', 'completed', '{"userMessageId":"m2"}');
  `);
  assert.equal(reader.compacting("t"), false);
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'queued' WHERE run_id = 'r2'; UPDATE orchestration_v2_projection_runs SET status = 'failed' WHERE run_id = 'r1'");
  assert.equal(reader.compacting("t"), false);
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'running' WHERE run_id = 'r1'");
  for (const status of ["queued", "preparing", "starting", "running", "waiting"]) {
    db.prepare("UPDATE orchestration_v2_projection_runs SET status = ? WHERE run_id = 'r2'").run(status);
    assert.equal(reader.compacting("t"), true);
    assert.equal(reader.compacting("other"), false);
  }
  db.exec(`UPDATE orchestration_v2_projection_runs SET status = 'queued', payload_json = '{"userMessageId":"m2","queueHeld":true}' WHERE run_id = 'r2'`);
  assert.equal(reader.compacting("t"), false);

  const add = (thread: string, type: string, status: string, minute: number): void =>
    void db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?)").run(thread, type, status, at(50), JSON.stringify({ completedAt: at(minute) }));
  assert.equal(reader.compactedAt("t"), null);
  add("t", "compaction", "completed", 5);
  add("t", "compaction", "completed", 9);
  add("t", "compaction", "interrupted", 20);
  add("t", "command_execution", "completed", 30);
  add("other", "compaction", "completed", 40);
  assert.equal(reader.compactedAt("t"), Date.parse(at(9)));
  db.close();
});

interface Item {
  type: string;
  text?: string;
  phase?: string;
  intent?: string;
  driver?: string;
  status?: string;
}

const answersOf = (items: Item[]) => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const reader = new T3Reader(home);
  const db = new DatabaseSync(reader.file);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_turn_items (run_id, ordinal, type, status, payload_json);
    CREATE TABLE orchestration_v2_projection_messages (message_id, run_id, role, streaming, created_at, payload_json);
  `);
  items.forEach(({ type, text, phase, intent, driver = "claudeAgent", status = "completed" }, index) => {
    const id = `i${index}`;
    const spoken = type.endsWith("_message");
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items VALUES ('r', ?, ?, ?, ?)").run(index, type, status, JSON.stringify({ ...(spoken ? { messageId: id, text } : {}), phase, inputIntent: intent, nativeItemRef: type === "user_message" ? null : { driver } }));
    if (spoken) db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, 'r', ?, 0, ?, ?)").run(id, type === "user_message" ? "user" : "assistant", at(index), JSON.stringify({ text }));
  });
  db.close();
  return reader.answers("r").map(({ text, heard, early }) => [early ? "early" : "last", text, heard.join(" ")]);
};

const asked: Item = { type: "user_message", text: "is the lamp fixed", intent: "turn_start" };
const steer: Item = { type: "user_message", text: "oh wait, it's on", intent: "promoted_queued_to_steer" };
const tool: Item = { type: "command_execution" };
const said = (text: string, phase?: string, rest: Partial<Item> = {}): Item => ({ type: "assistant_message", text, phase, ...rest });
const done = "final_answer";

test("an answer finished right before a steered message counts, with what each one heard", () => {
  assert.deepEqual(answersOf([asked, { type: "reasoning" }, tool, said("yes, since tuesday", done), steer, said("NO_REPLY"), { type: "checkpoint" }]), [
    ["early", "yes, since tuesday", "i0"], ["last", "NO_REPLY", "i4"],
  ]);
  assert.deepEqual(answersOf([asked, said("one", done), steer, tool, said("two", done), { ...steer, intent: "steer" }, steer, said("three")]), [
    ["early", "one", "i0"], ["early", "two", "i2"], ["last", "three", "i5 i6"],
  ]);
});

test("text between tool calls never counts as an answer", () => {
  const last = ["last", "both done", "i0 i3"];
  assert.deepEqual(answersOf([asked, said("looking now"), tool, steer, said("still looking"), tool, said("both done")]), [last]);
  for (const text of [said("looking now"), said("looking now", "commentary"), said("looking now", done, { driver: "antigravity" }), said("looking now", done, { status: "interrupted" })]) {
    assert.deepEqual(answersOf([asked, tool, text, steer, said("both done")]), [["last", "both done", "i0 i3"]]);
  }
  for (const next of [tool, { type: "notification" }, { type: "reasoning" }]) assert.deepEqual(answersOf([asked, said("looking now", done), next, steer, said("both done")]), [last]);
});

test("a run without more text after an early answer has just that one, and an empty run has none", () => {
  assert.deepEqual(answersOf([asked, said("yes", done), steer, tool]), [["early", "yes", "i0"]]);
  assert.deepEqual(answersOf([asked, tool]), []);
});

test("a failed turn with three queued messages stays visible in the watch and thread list", () => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const reader = new T3Reader(home);
  const db = new DatabaseSync(reader.file);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id, project_id, title, runtime_mode, created_at, updated_at, deleted_at, archived_at, payload_json);
    CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id, status);
    CREATE TABLE orchestration_v2_projection_runs (run_id, thread_id, ordinal, status, payload_json);
    CREATE TABLE orchestration_v2_projection_messages (message_id, payload_json);
    INSERT INTO orchestration_v2_projection_threads VALUES ('t', 'p', 'test', 'default', '${at(1)}', '${at(2)}', NULL, NULL, '{}');
    INSERT INTO orchestration_v2_projection_runs VALUES
      ('a', 't', 1, 'failed', '{"completedAt":"${at(2)}"}'),
      ('b', 't', 2, 'queued', '{}'), ('c', 't', 3, 'queued', '{}'), ('d', 't', 4, 'queued', '{}');
  `);
  const check = (id: string, state: string) => {
    const thread = reader.thread("t")!;
    assert.deepEqual([thread.runId, thread.state], [id, state]);
    assert.deepEqual(reader.threads(0), [thread]);
  };
  check("a", "failed");
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE run_id = 'b'");
  assert.equal(reader.thread("t")!.state, "working");
  db.exec(`UPDATE orchestration_v2_projection_runs SET payload_json = '{"queueHeld":true}' WHERE status = 'queued'`);
  check("b", "done");
  db.close();
});
