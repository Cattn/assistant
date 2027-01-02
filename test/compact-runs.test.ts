import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ThreadWatcher } from "../src/brain/watcher.ts";
import { Store } from "../src/db.ts";
import { type ThreadSnapshot, toLinkedThread } from "../src/t3/linked.ts";
import { T3Reader } from "../src/t3/reader.ts";
import { tempDir } from "./helpers.ts";

const at = new Date().toISOString();

const setup = (digestMinutes = 0) => {
  const home = tempDir();
  mkdirSync(join(home, "userdata"));
  const reader = new T3Reader(home);
  const db = new DatabaseSync(reader.file);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id, project_id, title, runtime_mode, created_at, updated_at, deleted_at, archived_at, payload_json);
    CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id, status);
    CREATE TABLE orchestration_v2_projection_runs (run_id, thread_id, ordinal, status, payload_json);
    CREATE TABLE orchestration_v2_projection_messages (message_id, run_id, role, streaming, created_at, payload_json);
    INSERT INTO orchestration_v2_projection_threads VALUES ('t', 'p', 'the job', 'full-access', '${at}', '${at}', NULL, NULL, '{"createdBy":"user"}');
  `);
  let ordinal = 0;
  const run = (id: string, text: string, status = "running"): void => {
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, 't', ?, ?, ?)").run(id, ++ordinal, status, JSON.stringify({ userMessageId: `m-${id}` }));
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'user', 0, ?, ?)").run(`m-${id}`, id, at, JSON.stringify({ text }));
  };
  const end = (id: string, status: string, final = ""): void => {
    db.prepare("UPDATE orchestration_v2_projection_runs SET status = ? WHERE run_id = ?").run(status, id);
    if (final) db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, 'assistant', 0, ?, ?)").run(`a-${id}`, id, at, JSON.stringify({ text: final }));
  };
  const sent: string[] = [];
  const store = new Store(":memory:");
  const watcher = new ThreadWatcher({ store, reader, linked: { linkedThread: async () => null }, digestMinutes, brainThread: () => null, emit: (_target, body) => sent.push(body) });
  return { reader, run, end, sent, store, watcher };
};

test("a compact run on a watched thread isn't reported, and the real runs around it are", () => {
  const s = setup();
  s.store.watch("t", "why", "private");
  s.run("r1", "do it");
  s.watcher.tick();
  s.end("r1", "completed", "did it");
  s.watcher.tick();
  for (const status of ["completed", "failed", "interrupted"]) {
    s.run(`c-${status}`, "/compact", "queued");
    s.watcher.tick();
    s.end(`c-${status}`, "running");
    s.watcher.tick();
    assert.equal(s.reader.thread("t")!.state, "working");
    s.end(`c-${status}`, status);
    s.watcher.tick();
  }
  assert.equal(s.sent.length, 1);
  s.run("r2", "and more");
  s.watcher.tick();
  s.end("r2", "completed", "did more");
  s.watcher.tick();
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[1]!, /did more/);
});

test("a finish right before a compact run is still reported, with its own last message", () => {
  const s = setup();
  s.store.watch("t", "why", "private");
  s.run("r1", "do it");
  s.watcher.tick();
  s.end("r1", "completed", "did it");
  s.run("c", "/compact", "completed");
  s.watcher.tick();
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0]!, /thread finished[\s\S]*did it/);
});

test("a compact run doesn't bring a thread into the digest", () => {
  const s = setup(30);
  s.run("r1", "do it", "completed");
  s.watcher.tick();
  s.run("c", "/compact", "running");
  s.watcher.tick();
  s.end("c", "completed");
  s.watcher.tick();
  s.watcher.tick(Date.now() + 31 * 60_000);
  assert.deepEqual(s.sent, []);
});

test("a compact run on a linked thread shows the work before it", () => {
  const message = (runId: string, role: string, text: string) => ({ runId, role, text, streaming: false, createdAt: at });
  const snapshot: ThreadSnapshot = {
    thread: { id: "t", projectId: "p", title: "x", runtimeMode: "full-access", createdAt: at, updatedAt: at },
    runs: [{ id: "r1", ordinal: 1, status: "completed" }, { id: "c", ordinal: 2, status: "completed" }], runtimeRequests: [],
    messages: [message("r1", "user", "do it"), message("r1", "assistant", "did it"), message("c", "user", "/compact")],
  };
  const { thread, finalText } = toLinkedThread(snapshot)!;
  assert.deepEqual(thread.beforeCompact, { runId: "r1", runStatus: "completed", state: "done" });
  assert.equal(finalText, "did it");
});
