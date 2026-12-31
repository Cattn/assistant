import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ThreadWatcher } from "../src/brain/watcher.ts";
import { type CommandDeps, runCommand } from "../src/commands.ts";
import { type Channel, Store } from "../src/db.ts";
import type { ThreadInfo } from "../src/t3/reader.ts";
import { FakeChat, ownerId, tempDir, thread } from "./helpers.ts";

const setup = (secret = true) => {
  const store = new Store(":memory:");
  if (secret) store.set("channel.secret", "1");
  const threads = new Map<string, ThreadInfo>(["t1", "t2"].map((id) => [id, thread({ threadId: id, runId: `run-${id}` })]));
  const sent: { target: Channel; body: string }[] = [];
  const push = (target: Channel, body: string): void => void sent.push({ target, body });
  const reader = { thread: (id: string) => threads.get(id) ?? null, threads: () => [...threads.values()], finalText: () => "all done" };
  const watcher = new ThreadWatcher({ store, reader, digestMinutes: 0, linked: { linkedThread: async () => null }, brainThread: () => null, emit: push });
  const deps = { config: { homeDir: "", t3Home: "", ownerId }, store, chat: new FakeChat(), reader, brainThread: () => null, report: push } as unknown as CommandDeps;
  const run = (...argv: string[]): Promise<string> => runCommand(deps, { argv, stdin: "", cwd: "" });
  const finish = (id: string, runId = `run-${id}`): void => {
    threads.set(id, thread({ threadId: id, runId, state: "done" }));
    watcher.tick();
  };
  return { store, sent, run, finish };
};

test("a watched thread reports to the channel picked for it", async () => {
  const s = setup();
  assert.match(await s.run("watch", "t1", "--channel", "secret", "a note"), /post to secret/);
  assert.match(await s.run("watch", "t2", "a note"), /post to private/);
  s.finish("t1");
  s.finish("t2");
  assert.deepEqual(s.sent.map((entry) => entry.target), ["secret", "private"]);
});

test("watching a thread again keeps its channel unless a new one is given", async () => {
  const s = setup();
  await s.run("watch", "t1", "--channel", "secret", "first");
  await s.run("watch", "t1", "second");
  s.finish("t1");
  assert.equal(s.sent[0]!.target, "secret");
  assert.match(s.sent[0]!.body, /second/);
  await s.run("watch", "t1", "--channel", "private", "third");
  s.finish("t1", "another-run");
  assert.equal(s.sent[1]!.target, "private");
});

test("reports go to secret while a secret thread is watched, or where they say", async () => {
  const s = setup();
  await s.run("tell", "one");
  await s.run("watch", "t1", "--channel", "secret");
  await s.run("tell", "two");
  await s.run("tell", "--channel", "private", "three");
  await s.run("unwatch", "t1");
  await s.run("tell", "--channel", "secret", "four");
  assert.deepEqual(s.sent.map((entry) => entry.target), ["private", "secret", "private", "secret"]);
});

test("threads and reports can't go to public, or to secret before it's set up", async () => {
  const s = setup(false);
  await assert.rejects(s.run("watch", "t1", "--channel", "public"), /private or secret/);
  await assert.rejects(s.run("tell", "--channel", "public", "hi"), /private or secret/);
  await assert.rejects(s.run("watch", "t1", "--channel", "secret"), /isn't set up/);
  assert.equal(s.store.watches().length, 0);
});

test("an older database keeps its watches and gets the channel column", () => {
  const file = join(tempDir(), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE watches (thread_id TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', last_key TEXT NOT NULL DEFAULT ''); INSERT INTO watches VALUES ('t1', 'a note', 'k')");
  old.close();
  const store = new Store(file);
  assert.deepEqual(store.watches().map((watch) => ({ ...watch })), [{ thread_id: "t1", note: "a note", last_key: "k", target: "private", environment: "", environment_label: "" }]);
  store.close();
});
