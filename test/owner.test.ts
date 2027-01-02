import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pick } from "../src/brain/model.ts";
import { OwnerBrain } from "../src/brain/owner.ts";
import { Store } from "../src/db.ts";
import { localDate } from "../src/lib/time.ts";
import type { Answer, ThreadGroup } from "../src/t3/reader.ts";
import { FakeChat, thread } from "./helpers.ts";

const setup = ({ spare = true, rotateHours = 0 } = {}) => {
  const store = new Store(":memory:");
  const chat = new FakeChat();
  const runs = new Map<string, string>();
  const finals = new Map<string, string>();
  const calls: string[] = [];
  let active: string | null = null;
  let next = 1;
  let down = false;
  let hasProject = false;
  let lateSteer = false;
  const stop = { works: true, forceWorks: true };
  const early = new Map<string, Answer[]>();
  const lastHeard = new Map<string, string[]>();
  const logs: string[] = [];
  const titles = { title: "a thread", group: [] as { threadId: string; group: ThreadGroup }[], fail: false, hang: false, renamed: [] as unknown[] };
  const access = { refusedWhileBusy: false };
  const hooks = { sending: (): void => undefined };
  const moved = new Map<string, string>();
  let model = { provider: "a", model: "opus" };
  let pick: Pick = { use: "default", urgent: false, reason: "" };
  const limits = new Map<string, number | null>();
  const after = new Map<string, { runId: string; continues: boolean }>();
  const compaction = { running: false, at: null as number | null, memory: "goals" as string | null };
  const quiet = { at: 1, usageBackAt: null as number | null, broken: false };
  const reader = {
    activity: () => {
      if (quiet.broken) throw new Error("no such column");
      return { at: quiet.at, usageBackAt: quiet.usageBackAt };
    },
    groupOf: () => titles.group,
    compacting: () => compaction.running,
    compactedAt: () => compaction.at,
    projects: () => (hasProject ? [{ id: "p", title: "Assistant", root: "C:\\home\\" }] : []),
    runForMessage: () => active,
    thread: (id: string) => thread({ threadId: id, title: titles.title, ...model, state: active ? "working" : "done", updatedAt: new Date(0).toISOString() }),
    activeRun: () => active,
    whereSentRunWent: (id: string) => moved.get(id) ?? null,
    runStatus: (id: string) => runs.get(id) ?? null,
    messageOf: (id: string) => `heard:${id}`,
    answers: (id: string): Answer[] => [...(early.get(id) ?? []), ...(finals.get(id) ? [{ id: `${id}:last`, text: finals.get(id)!, heard: lastHeard.get(id) ?? [], early: false }] : [])],
    usageLimit: (id: string) => (limits.has(id) ? { resetsAt: limits.get(id)! } : null),
    runAfter: (id: string) => after.get(id) ?? null,
  };
  const control = {
    async send(_thread: string, body: string) {
      hooks.sending();
      if (down) throw new Error("t3 is down");
      const runId = `run${next++}`;
      calls.push(`send:${body}`);
      runs.set(runId, active ? "queued" : "running");
      if (!active) active = runId;
      return { runId, delivery: runs.get(runId)! };
    },
    async start(options: { title: string; choice: { model: string } }) {
      titles.title = options.title;
      const runId = `boot${next++}`;
      calls.push("start", `model:${options.choice.model}`);
      runs.set(runId, "running");
      active = runId;
      return { threadId: `thread${next}`, runId };
    },
    async addProject() {
      hasProject = true;
      calls.push("project");
    },
    async steer(_thread: string, queued: string, target: string) {
      calls.push(`steer:${queued}>${target}`);
      runs.set(queued, "cancelled");
      if (!lateSteer) moved.set(queued, target);
    },
    async setFullAccess() {
      if (access.refusedWhileBusy && active) throw new Error("has an active turn");
      calls.push("full-access");
    },
    async keepOpen() {},
    async rename(id: string, title: string) {
      titles.renamed.push([id, title]);
      if (titles.hang) await new Promise(() => undefined);
      if (titles.fail) throw new Error("t3 said no");
      titles.title = title;
    },
    async renameGroup(id: string, from: ThreadGroup, name: string) {
      titles.renamed.push([id, { ...from, name }]);
      if (titles.fail) throw new Error("t3 said no");
      titles.group = titles.group.map((entry) => (entry.threadId === id ? { threadId: id, group: { ...from, name } } : entry));
    },
    async interrupt(_thread: string, runId: string) {
      calls.push(`interrupt:${runId}`);
      if (stop.works) complete("", "interrupted");
    },
    async forceStop(_thread: string, runId: string) {
      calls.push(`force:${runId}`);
      if (stop.forceWorks) complete("", "interrupted");
    },
    async setModel(id: string, choice: { provider: string; model: string }) {
      calls.push(`switch:${id}:${choice.model}`);
      model = { provider: choice.provider, model: choice.model };
    },
    async sendFresh(id: string, _text: string, choice: { provider: string; model: string }) {
      calls.push(`fresh:${id}:${choice.model}`);
      model = { provider: choice.provider, model: choice.model };
      active = `fresh${next++}`;
      runs.set(active, "running");
      return "m";
    },
  };
  const readMemory = () => {
    if (compaction.memory === null) throw new Error("no goals.md");
    return `<memory>${compaction.memory}</memory>`;
  };
  const create = () => new OwnerBrain({
    config: { homeDir: "c:/home", brain: { default: { provider: "a", model: "opus", options: [] }, spare: spare ? { provider: "b", model: "astra", options: [] } : null, spareWhenBehind: 20, usageHub: undefined, rotateHours, rotateIdleMinutes: 45, stuckMinutes: 45 } },
    store, chat, reader, control, pickModel: async () => pick, bootstrap: () => "boot", memory: readMemory, afterTurn: async () => undefined, log: (line) => logs.push(line),
  });
  let brain = create();
  const complete = (text: string, status = "completed") => {
    finals.set(active!, text);
    runs.set(active!, status);
    active = null;
  };
  let clock = Date.now();
  const tick = (ms = 10_000) => brain.tick((clock += ms));
  const boot = async () => {
    brain.enqueue("message", "private", "first", "m0");
    await tick();
    complete("ready");
    await tick();
    complete("NO_REPLY");
    await tick();
    calls.length = 0;
    chat.sent.length = 0;
  };
  const limit = (resetsAt: number | null) => {
    const runId = active!;
    limits.set(runId, resetsAt);
    complete("API Error: Request rejected (429)", "failed");
    return runId;
  };
  const resume = (failed: string, continues = true) => {
    active = `resumed${next++}`;
    runs.set(active, "running");
    after.set(failed, { runId: active, continues });
  };
  const rerun = (queued: string) => {
    active = `rerun${next++}`;
    runs.set(active, "running");
    moved.set(queued, active);
  };
  const pass = async (minutes: number) => {
    for (let i = 0; i < minutes * 3; i++) await tick(20_000);
  };
  const answer = (text: string, ...heard: string[]) => {
    const list = early.get(active!) ?? [];
    early.set(active!, [...list, { id: `${active}:${list.length}`, text, heard: heard.map((run) => `heard:${run}`), early: true }]);
  };
  const hears = (...runIds: string[]) => lastHeard.set(active!, runIds.map((run) => `heard:${run}`));
  const sentRuns = () => [...runs.keys()].filter((id) => id.startsWith("run"));
  const restart = () => (brain = create());
  const compact = (running: boolean) => {
    if (running) {
      active = `compact${next++}`;
      runs.set(active, "running");
    } else {
      complete("Compacted");
      compaction.at = Math.max(Date.now(), compaction.at ?? 0) + 1_000;
    }
    compaction.running = running;
  };
  return { compact, compaction, access, answer, hears, sentRuns, restart, titles, logs, quiet, stop, pass, hooks, limit, resume, now: () => clock, rerun, setLateSteer: (value: boolean) => (lateSteer = value), store, chat, get brain() { return brain; }, calls, complete, tick, boot, setDown: (value: boolean) => (down = value), active: () => active, setModel: (provider: string, name: string) => (model = { provider, model: name }), setPick: (use: Pick["use"]) => (pick = { use, urgent: false, reason: "" }) };
};

test("first message starts a full access session and waits for it before delivering", async () => {
  const s = setup();
  s.brain.enqueue("message", "private", "hello", "m1");
  await s.tick();
  assert.deepEqual(s.calls.slice(0, 4), ["project", "start", "model:opus", "full-access"]);
  const sentEarly = s.calls.some((call) => call.startsWith("send:"));
  if (!sentEarly) {
    s.complete("bootstrap chatter");
    await s.tick();
  }
  assert.equal(s.chat.sent.length, 0);
  assert.ok(s.calls.indexOf("send:hello") > s.calls.indexOf("full-access"));
});

test("when full access is refused during the first turn, messages wait until it went through", async () => {
  const s = setup();
  s.access.refusedWhileBusy = true;
  s.brain.enqueue("message", "private", "hello", "m1");
  await s.tick();
  s.restart();
  await s.tick();
  assert.ok(!s.calls.includes("full-access") && !s.calls.includes("send:hello"));
  s.complete("bootstrap chatter");
  await s.tick();
  assert.deepEqual(s.calls.slice(-2), ["full-access", "send:hello"]);
  assert.ok(!s.logs.some((line) => line.includes("failed")));
  s.complete("hey");
  await s.tick();
  assert.equal(s.chat.sent.length, 1);
  assert.equal(s.calls.filter((call) => call === "full-access").length, 1);
});

test("bootstrap output is never posted and real replies are", async () => {
  const s = setup();
  s.brain.enqueue("message", "private", "hello", "m1");
  await s.tick();
  s.complete("bootstrap chatter");
  await s.tick();
  s.complete("hey, all good");
  await s.tick();
  assert.deepEqual(s.chat.sent, [{ channel: "private", message: { text: "hey, all good", files: [], replyTo: "m1" } }]);
});

test("NO_REPLY stays silent", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "thanks", "m1");
  await s.tick();
  s.complete("NO_REPLY");
  await s.tick();
  assert.equal(s.chat.sent.length, 0);
});

test("a follow-up in the same channel steers the running turn", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "do a thing", "m1");
  await s.tick();
  const running = s.active();
  s.brain.enqueue("message", "private", "actually do it differently", "m2");
  await s.tick();
  assert.ok(s.calls.some((call) => call.startsWith("steer:") && call.endsWith(`>${running}`)));
  s.complete("done");
  await s.tick();
  assert.equal(s.chat.sent.length, 1);
  assert.equal(s.chat.sent[0]!.message.replyTo, "m2");
});

test("a message that arrives as the turn ends still gets its answer posted", async () => {
  const s = setup();
  await s.boot();
  s.setLateSteer(true);
  s.brain.enqueue("message", "private", "first thing", "m1");
  await s.tick();
  s.brain.enqueue("message", "private", "second thing", "m2");
  await s.tick();
  const queued = s.calls.find((call) => call.startsWith("steer:"))!.slice("steer:".length).split(">")[0]!;
  s.complete("first answer");
  await s.tick(1_000);
  s.rerun(queued);
  await s.tick(1_000);
  s.complete("second answer");
  await s.tick(1_000);
  assert.deepEqual(s.chat.sent.map((entry) => entry.message.text), ["first answer", "second answer"]);
  assert.equal(s.chat.sent[1]!.message.replyTo, "m2");
  assert.equal(s.store.get("brain.steered"), null);
});

test("a steered message that joined its turn is only answered once", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "do a thing", "m1");
  await s.tick();
  s.brain.enqueue("message", "private", "and this", "m2");
  await s.tick();
  s.complete("both done");
  await s.tick();
  await s.tick(61_000);
  await s.tick();
  assert.equal(s.chat.sent.length, 1);
  assert.equal(s.store.get("brain.steered"), null);
});

test("a public message never joins a private turn", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "secret plans", "m1");
  await s.tick();
  s.brain.enqueue("message", "public", "what's up", "m2");
  await s.tick();
  assert.equal(s.calls.filter((call) => call.startsWith("send:")).length, 1);
  s.complete("private answer");
  await s.tick();
  s.complete("public answer");
  await s.tick();
  assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.text]), [["private", "private answer"], ["public", "public answer"]]);
});

test("nothing is lost while t3 is down, and they're told once", async () => {
  const s = setup();
  await s.boot();
  s.setDown(true);
  s.brain.enqueue("message", "private", "hello?", "m1");
  for (let i = 0; i < 5; i++) await s.tick(200_000);
  assert.equal(s.chat.sent.length, 1);
  assert.match(s.chat.sent[0]!.message.text!, /can't reach t3/);
  s.setDown(false);
  await s.tick(200_000);
  assert.ok(s.calls.includes("send:hello?"));
});

const refuse = (chat: FakeChat): string[] => {
  const tried: string[] = [];
  chat.send = async (channel) => {
    tried.push(channel);
    throw new Error("no access");
  };
  return tried;
};

for (const channel of ["private", "secret", "public"] as const) {
  const about = channel === "public" ? /^(?!.*(t3|thread|turn)).*went wrong/i : /died on me.*t3/;
  const down = channel === "public" ? /^(?!.*t3).*can't answer right now/i : /can't reach t3/;

  test(`a failed turn from ${channel} is reported there, as a reply`, async () => {
    const s = setup();
    await s.boot();
    s.brain.enqueue("message", channel, "hello", "m1");
    await s.tick();
    s.complete("", "failed");
    await s.tick();
    assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.replyTo]), [[channel, "m1"]]);
    assert.match(s.chat.sent[0]!.message.text!, about);
  });

  test(`a failed turn from ${channel} that can't be reported there is only logged`, async () => {
    const s = setup();
    await s.boot();
    s.brain.enqueue("message", channel, "hello", "m1");
    await s.tick();
    s.complete("", "failed");
    const tried = refuse(s.chat);
    await s.tick();
    await s.tick();
    assert.deepEqual(tried, [channel]);
    assert.ok(s.logs.some((line) => line.includes("no access")));
  });

  test(`t3 being down is said in ${channel} when the oldest message waits there`, async () => {
    const s = setup();
    await s.boot();
    s.setDown(true);
    s.brain.enqueue("event", "private", "a report");
    s.brain.enqueue("message", channel, "hello?", "m1");
    s.brain.enqueue("message", channel === "private" ? "secret" : "private", "and this", "m2");
    for (let i = 0; i < 5; i++) await s.tick(200_000);
    assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.replyTo]), [[channel, "m1"]]);
    assert.match(s.chat.sent[0]!.message.text!, down);
  });

  test(`t3 being down is only logged when ${channel} can't be posted in`, async () => {
    const s = setup();
    await s.boot();
    s.setDown(true);
    s.brain.enqueue("message", channel, "hello?", "m1");
    const tried = refuse(s.chat);
    for (let i = 0; i < 5; i++) await s.tick(200_000);
    assert.deepEqual(tried, [channel]);
    assert.ok(s.logs.some((line) => line.includes("no access")));
  });
}

test("fresh saves memory, then clears context in the same thread", async () => {
  const s = setup();
  await s.boot();
  const thread = s.brain.threadId;
  await s.brain.startFresh();
  await s.tick();
  assert.ok(s.calls.some((call) => call.includes("save anything")));
  s.complete("NO_REPLY");
  await s.tick();
  s.brain.enqueue("message", "private", "morning", "m9");
  await s.tick();
  assert.ok(s.calls.includes(`fresh:${thread}:opus`));
  assert.ok(!s.calls.includes("send:morning"));
  s.complete("bootstrap chatter");
  await s.tick();
  assert.ok(s.calls.includes("send:morning"));
  assert.ok(!s.calls.includes("start"));
  assert.equal(s.brain.threadId, thread);
  assert.equal(s.chat.sent.length, 0);
});

const withMemory = (calls: string[]): string[] => calls.filter((call) => call.includes("<memory>"));

test("a message that arrives while t3 compacts waits, and is then answered where it belongs", async () => {
  const s = setup();
  await s.boot();
  s.compact(true);
  s.brain.enqueue("event", "none", "a thread finished");
  s.brain.enqueue("message", "secret", "you there?", "m1");
  await s.pass(3);
  assert.deepEqual(s.calls, []);
  s.restart();
  await s.tick();
  assert.deepEqual(s.calls, []);
  s.compact(false);
  await s.tick();
  assert.equal(s.calls.length, 1);
  assert.match(s.calls.join(), /<memory>goals<\/memory>\n\na thread finished$/);
  s.complete("NO_REPLY");
  await s.tick();
  assert.equal(s.calls.at(-1), `send:you there?\n\n(this is the secret channel, only they can see it. your final message gets posted there)`);
  s.complete("yep");
  await s.tick();
  assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.text, entry.message.replyTo]), [["secret", "yep", "m1"]]);
});

test("t3's own compact turn is never posted, stopped as stuck or followed by a turn of its own", async () => {
  const s = setup();
  await s.boot();
  s.compact(true);
  await s.pass(60);
  s.compact(false);
  await s.pass(60);
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.chat.sent, []);
  assert.deepEqual(s.store.turns(), []);
});

test("memory is given again exactly once after each compaction, also across a restart", async () => {
  const s = setup();
  await s.boot();
  const say = async (text: string) => {
    s.brain.enqueue("message", "private", text, "m");
    await s.tick();
    s.complete("ok");
    await s.tick();
  };
  await say("before");
  assert.equal(withMemory(s.calls).length, 0);
  s.compact(true);
  s.compact(false);
  await say("one");
  s.restart();
  await say("two");
  assert.deepEqual(withMemory(s.calls).map((call) => call.endsWith("one")), [true]);
  s.compact(true);
  s.compact(false);
  await say("three");
  await say("four");
  assert.deepEqual(withMemory(s.calls).map((call) => call.split("\n").at(-1)), ["one", "three"]);
});

test("a compaction inside a normal turn gives memory with the next message, steered or not", async () => {
  for (const running of [true, false]) {
    const s = setup();
    await s.boot();
    s.brain.enqueue("message", "private", "a long job", "m1");
    await s.tick();
    s.compaction.at = Date.now() + 1_000;
    if (!running) {
      s.complete("done");
      await s.tick();
    }
    s.brain.enqueue("message", "private", "and this", "m2");
    await s.tick();
    assert.equal(s.calls.some((call) => call.startsWith("steer:")), running);
    s.complete("all done");
    await s.tick();
    s.brain.enqueue("message", "private", "thanks", "m3");
    await s.tick();
    assert.deepEqual(withMemory(s.calls).map((call) => call.split("\n").at(-1)), ["and this"]);
  }
});

test("memory that didn't go out is still owed", async () => {
  const s = setup();
  await s.boot();
  s.compaction.at = Date.now() + 1_000;
  s.setDown(true);
  s.brain.enqueue("message", "private", "hello", "m1");
  await s.tick();
  s.setDown(false);
  s.compaction.memory = null;
  await s.tick(200_000);
  assert.deepEqual(s.calls, ["send:hello"]);
  s.complete("hi");
  await s.tick();
  s.compaction.memory = "goals";
  s.brain.enqueue("message", "private", "again", "m2");
  await s.tick();
  assert.equal(withMemory(s.calls).length, 1);
});

for (const status of ["failed", "interrupted", "cancelled"]) test(`memory in a turn that ends ${status} is given again until one completes`, async () => {
  const s = setup();
  await s.boot();
  s.compaction.at = Date.now() + 1_000;
  const say = async (text: string, ends: string) => {
    s.brain.enqueue("message", "private", text, "m");
    await s.tick();
    s.complete("ok", ends);
    await s.tick();
  };
  await say("one", status);
  s.restart();
  await say("two", "completed");
  await say("three", "completed");
  assert.deepEqual(withMemory(s.calls).map((call) => call.split("\n").at(-1)), ["one", "two"]);
});

test("memory in a steered message that missed its turn only counts once its own turn completes", async () => {
  const s = setup();
  await s.boot();
  s.setLateSteer(true);
  s.brain.enqueue("message", "private", "a long job", "m1");
  await s.tick();
  s.compaction.at = Date.now() + 1_000;
  s.brain.enqueue("message", "private", "and this", "m2");
  await s.tick();
  const queued = s.calls.find((call) => call.startsWith("steer:"))!.slice("steer:".length).split(">")[0]!;
  s.complete("job done");
  await s.tick(1_000);
  assert.equal(s.store.get("brain.memoryAt"), null);
  s.rerun(queued);
  await s.tick(1_000);
  s.complete("this too");
  await s.tick(1_000);
  assert.equal(s.store.get("brain.memoryAt"), String(s.compaction.at));
});

test("a message held by a long compaction is logged and said once, where it was sent", async () => {
  const s = setup();
  await s.boot();
  s.compact(true);
  await s.pass(20);
  s.brain.enqueue("event", "none", "a thread finished");
  s.brain.enqueue("message", "secret", "you there?", "m1");
  await s.pass(4);
  assert.equal(s.chat.sent.length, 0);
  await s.pass(20);
  s.restart();
  await s.pass(20);
  assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.replyTo]), [["secret", "m1"]]);
  assert.match(s.chat.sent[0]!.message.text!, /compacting/);
  assert.equal(s.logs.filter((line) => line.includes("still compacting")).length, 1);
  s.compact(false);
  await s.tick();
  assert.match(s.calls.join(), /a thread finished$/);
  s.complete("NO_REPLY");
  await s.tick();
  assert.match(s.calls.at(-1)!, /you there\?/);
  s.complete("yep");
  await s.tick();
  s.compact(true);
  s.brain.enqueue("event", "secret", "a report");
  await s.pass(10);
  assert.equal(s.chat.sent.at(-1)!.channel, "private");
  assert.equal(s.chat.sent.length, 3);
});

test("a cleared session doesn't get memory for a compaction from before it", async () => {
  const s = setup();
  await s.boot();
  s.compaction.at = Date.now() - 1;
  s.store.set("brain.startedAt", "0");
  s.store.set("brain.needsFresh", "1");
  s.brain.enqueue("message", "private", "morning", "m1");
  await s.tick();
  s.complete("ready");
  await s.tick();
  assert.ok(s.calls.includes("send:morning"));
});

test("fresh waits for a compaction too", async () => {
  const s = setup();
  await s.boot();
  s.store.set("brain.needsFresh", "1");
  s.compact(true);
  s.brain.enqueue("message", "private", "morning", "m1");
  await s.tick();
  assert.deepEqual(s.calls, []);
  s.compact(false);
  await s.tick();
  assert.match(s.calls.join(), /^fresh:/);
});

test("without a timer the context is never cleared by itself", async () => {
  const s = setup();
  await s.boot();
  await s.tick(72 * 3_600_000);
  await s.tick();
  assert.deepEqual(s.calls, []);
});

test("with a timer, idle sessions are cleared after that time", async () => {
  const s = setup({ rotateHours: 24 });
  await s.boot();
  await s.tick(25 * 3_600_000);
  await s.tick();
  assert.ok(s.calls.some((call) => call.includes("save anything")));
});

test("fresh during another silent turn still saves memory before switching", async () => {
  const s = setup();
  await s.boot();
  const old = s.brain.threadId;
  s.brain.enqueue("event", "none", "tidy up");
  await s.tick();
  s.complete("NO_REPLY");
  await s.brain.startFresh();
  await s.tick();
  assert.equal(s.store.get("brain.needsFresh"), null);
  assert.ok(s.calls.some((call) => call.includes("save anything")));
  s.complete("NO_REPLY");
  await s.tick();
  assert.equal(s.store.get("brain.needsFresh"), "1");
  assert.equal(s.brain.threadId, old);
});

test("a better model is switched on the same thread, keeping the conversation", async () => {
  const s = setup();
  await s.boot();
  const thread = s.brain.threadId;
  s.setPick("spare");
  await s.tick(11 * 60_000);
  assert.deepEqual(s.calls, [`switch:${thread}:astra`]);
  assert.equal(s.brain.using, "spare");
  assert.equal(s.brain.threadId, thread);
});

test("without a spare model it never switches, on an idle thread, a new one or a refresh", async () => {
  const s = setup({ spare: false });
  s.setPick("spare");
  await s.boot();
  await s.tick(11 * 60_000);
  assert.equal(s.calls.length, 0);
  s.store.set("brain.needsFresh", "1");
  s.brain.enqueue("message", "private", "hi", "m1");
  await s.tick();
  assert.ok(s.calls.some((call) => call.startsWith("fresh:") && call.endsWith(":opus")));
  assert.ok(!s.calls.some((call) => call.includes("astra")));
});

test("out of usage, it says so once, holds messages, and posts the resumed reply where it belongs", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "secret", "how's cedar", "m1");
  await s.tick();
  const failed = s.limit(s.now() + 3_600_000);
  await s.tick();
  assert.equal(s.chat.sent.length, 1);
  assert.equal(s.chat.sent[0]!.channel, "secret");
  assert.match(s.chat.sent[0]!.message.text ?? "", /out of claude usage until about/);
  const before = s.calls.length;
  s.brain.enqueue("message", "private", "and willow", "m2");
  await s.tick();
  await s.tick(1_800_000);
  assert.equal(s.calls.length, before);
  s.resume(failed);
  await s.tick(1_800_000);
  s.complete("cedar's fine");
  await s.tick();
  assert.deepEqual(s.chat.sent.slice(1).map((entry) => [entry.channel, entry.message.text, entry.message.replyTo]), [["secret", "cedar's fine", "m1"]]);
  assert.ok(s.calls.some((call) => call.includes("and willow")));
});

test("running out twice in a row still tells them only once", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "hi", "m1");
  await s.tick();
  const first = s.limit(null);
  await s.tick();
  s.resume(first);
  await s.tick();
  const second = s.limit(null);
  await s.tick();
  assert.equal(s.chat.sent.length, 1);
  s.resume(second);
  await s.tick();
  s.complete("back");
  await s.tick();
  assert.deepEqual(s.chat.sent.map((entry) => entry.message.text).slice(1), ["back"]);
});

test("held messages go out by themselves if t3 never resumes", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("event", "none", "a digest");
  await s.tick();
  s.limit(s.now() + 60_000);
  await s.tick();
  assert.equal(s.chat.sent.length, 0);
  s.brain.enqueue("message", "private", "still there?", "m1");
  await s.tick();
  assert.ok(!s.calls.some((call) => call.includes("still there?")));
  await s.tick(12 * 60_000);
  assert.ok(s.calls.some((call) => call.includes("still there?")));
});

test("a model picked by hand in t3 is left alone", async () => {
  const s = setup();
  await s.boot();
  s.setModel("a", "something-else");
  s.setPick("spare");
  await s.tick(11 * 60_000);
  assert.deepEqual(s.calls, []);
});

test("a secret message gets its own turn and its reply stays there", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "how's willow", "m1");
  await s.tick();
  s.brain.enqueue("message", "secret", "the other thing", "m2");
  await s.tick();
  s.complete("willow's fine");
  await s.tick();
  s.complete("secret answer");
  await s.tick();
  assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.text]), [["private", "willow's fine"], ["secret", "secret answer"]]);
});

test("a passed-on note never joins a public turn, and its reply stays in secret", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "public", "what's up", "m1");
  await s.tick();
  s.brain.enqueue("event", "secret", "[passed on] a note");
  await s.tick();
  assert.equal(s.calls.filter((call) => call.startsWith("send:")).length, 1);
  s.complete("public answer");
  await s.tick();
  s.complete("they want to know something private, ok?");
  await s.tick();
  await s.tick();
  assert.equal(s.calls.filter((call) => call.includes("[passed on]")).length, 1);
  assert.deepEqual(s.chat.sent.map((entry) => entry.channel), ["public", "secret"]);
});

test("things that piled up become one turn per channel, even when interleaved", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("event", "private", "[wake 1] stretch");
  s.brain.enqueue("message", "secret", "hush", "m1");
  s.brain.enqueue("event", "private", "[watcher ci] green");
  s.brain.enqueue("message", "private", "[caught up] three messages", "m2");
  await s.tick();
  s.complete("one answer");
  await s.tick();
  s.complete("secret answer");
  await s.tick();
  const sends = s.calls.filter((call) => call.startsWith("send:"));
  assert.equal(sends.length, 2);
  assert.match(sends[0]!, /stretch[\s\S]*green[\s\S]*three messages[\s\S]*these 3 came in together/);
  assert.ok(!sends[0]!.includes("hush"));
  assert.deepEqual(s.chat.sent.map((entry) => [entry.channel, entry.message.text]), [["private", "one answer"], ["secret", "secret answer"]]);
});

test("quick talk messages become one turn, and its final message stays out of public", async () => {
  const s = setup();
  await s.boot();
  const now = Date.now();
  s.brain.enqueue("talk", "secret", "[talk] one");
  await s.brain.tick(now + 1_000);
  assert.equal(s.calls.length, 0);
  s.brain.enqueue("talk", "secret", "[talk] two");
  await s.tick();
  assert.equal(s.calls.filter((call) => call.startsWith("send:")).length, 1);
  assert.match(s.calls[0]!, /one[\s\S]*two[\s\S]*one public answer per person/);
  s.complete("note for the owner");
  await s.tick();
  assert.deepEqual(s.chat.sent.map((entry) => entry.channel), ["secret"]);
});

const sends = (s: { calls: string[] }) => s.calls.filter((call) => call.startsWith("send:"));

test("it waits 3 seconds after the last message, so quick ones share a turn", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "one", "m1");
  const start = Date.now();
  await s.brain.tick(start + 2_500);
  assert.equal(sends(s).length, 0);
  await s.brain.tick(start + 3_500);
  assert.equal(sends(s).length, 1);
});

test("it keeps waiting while the owner types there, for 20 seconds at most", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "one", "m1");
  const start = Date.now();
  for (const at of [2_000, 10_000, 18_000]) s.brain.ownerTyping("private", true, start + at), await s.brain.tick(start + at + 1_500);
  assert.equal(sends(s).length, 0);
  await s.brain.tick(start + 20_500);
  assert.equal(sends(s).length, 1);
});

test("the wait ends when typing stops, and typing elsewhere or before an event doesn't count", async () => {
  const stopped = setup();
  await stopped.boot();
  stopped.brain.enqueue("message", "private", "one", "m1");
  const start = Date.now();
  stopped.brain.ownerTyping("private", true, start + 2_000);
  await stopped.brain.tick(start + 11_000);
  assert.equal(sends(stopped).length, 0);
  await stopped.brain.tick(start + 12_500);
  assert.equal(sends(stopped).length, 1);
  for (const [kind, typedIn] of [["message", "secret"], ["event", "private"]] as const) {
    const s = setup();
    await s.boot();
    s.brain.enqueue(kind, "private", "one");
    const now = Date.now();
    s.brain.ownerTyping(typedIn, true, now + 3_000);
    await s.brain.tick(now + 4_000);
    assert.equal(sends(s).length, 1);
  }
});

test("a message counts as being handed over only while t3 is taking it", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "one", "m1");
  const { id } = s.store.pendingInbox()[0]!;
  const seen: boolean[] = [];
  s.hooks.sending = () => void seen.push(s.brain.isSending(id));
  s.setDown(true);
  await s.tick();
  assert.deepEqual([...seen, s.brain.isSending(id)], [true, false]);
  assert.equal(s.store.pendingInbox().length, 1);
});

const cuts = (s: { calls: string[] }) => s.calls.filter((call) => call.startsWith("interrupt:"));

const waitingTurn = async (target: "private" | "secret" = "private") => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", target, "fix the build", "m1");
  await s.tick();
  s.calls.length = 0;
  return s;
};

test("a stuck turn is stopped, they get one line, and the brain hears it was the watchdog", async () => {
  const s = await waitingTurn("secret");
  const stuck = s.active();
  await s.pass(44);
  assert.deepEqual(cuts(s), []);
  await s.pass(3);
  assert.deepEqual(cuts(s), [`interrupt:${stuck}`]);
  assert.equal(s.chat.sent.length, 1);
  assert.equal(s.chat.sent[0]!.channel, "secret");
  assert.match(s.chat.sent[0]!.message.text!, /got stuck/);
  assert.equal(sends(s).length, 1);
  assert.match(sends(s)[0]!, /\[watchdog\][\s\S]*wasn't the owner[\s\S]*check what already happened/);
  s.complete("fixed, it had gone through");
  await s.tick();
  assert.deepEqual([s.chat.sent[1]!.channel, s.chat.sent[1]!.message.text, s.chat.sent[1]!.message.replyTo], ["secret", "fixed, it had gone through", "m1"]);
  assert.equal(s.store.get("brain.cut"), null);
});

test("a long turn that keeps showing activity is left alone", async () => {
  const s = await waitingTurn();
  for (let i = 0; i < 12; i++) {
    await s.pass(30);
    s.quiet.at += 1;
  }
  assert.deepEqual(cuts(s), []);
});

test("time asleep doesn't count towards being stuck", async () => {
  const s = await waitingTurn();
  await s.pass(20);
  await s.tick(9 * 3_600_000);
  await s.pass(20);
  await s.tick(9 * 3_600_000);
  assert.deepEqual(cuts(s), []);
  await s.pass(8);
  assert.equal(cuts(s).length, 1);
});

test("getting stuck again right after is reported and left", async () => {
  const s = await waitingTurn();
  await s.pass(47);
  assert.equal(sends(s).length, 1);
  await s.pass(47);
  await s.pass(100);
  assert.equal(cuts(s).length, 2);
  assert.equal(sends(s).length, 1);
  assert.deepEqual(s.chat.sent.map((entry) => /leaving it/.test(entry.message.text!)), [false, true]);
  s.brain.enqueue("message", "private", "try something else", "m2");
  await s.tick();
  assert.match(sends(s)[1]!, /stuck twice[\s\S]*try something else/);
  s.complete("ok");
  await s.tick();
  s.brain.enqueue("message", "private", "and again", "m3");
  await s.tick();
  assert.equal(sends(s)[2], "send:and again");
  await s.pass(47);
  assert.match(sends(s)[3]!, /\[watchdog\]/);
});

test("a stuck turn nobody waits on is only reported if it happens twice", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("event", "none", "a digest");
  await s.tick();
  await s.pass(47);
  assert.equal(cuts(s).length, 1);
  assert.equal(s.chat.sent.length, 0);
  await s.pass(47);
  assert.deepEqual(s.chat.sent.map((entry) => entry.channel), ["private"]);
});

test("waiting for usage is never cut, for the turn or a subagent of it", async () => {
  const s = await waitingTurn();
  s.quiet.usageBackAt = s.now() + 3 * 3_600_000;
  await s.pass(175);
  assert.deepEqual(cuts(s), []);
  const limited = await waitingTurn();
  limited.limit(limited.now() + 4 * 3_600_000);
  await limited.pass(120);
  assert.deepEqual(cuts(limited), []);
});

test("nothing is cut when t3's activity can't be read", async () => {
  const s = await waitingTurn();
  s.quiet.broken = true;
  await s.pass(100);
  assert.deepEqual(cuts(s), []);
  s.brain.enqueue("message", "private", "still delivering", "m2");
  await s.tick();
  assert.equal(sends(s).length, 1);
});

test("a turn that ignores the stop is force stopped, and messages wait instead of joining it", async () => {
  const s = await waitingTurn();
  const stuck = s.active();
  s.stop.works = false;
  s.stop.forceWorks = false;
  await s.pass(47);
  s.brain.enqueue("message", "private", "hello?", "m2");
  await s.pass(1);
  assert.equal(sends(s).length, 0);
  await s.pass(20);
  assert.deepEqual(s.calls.filter((call) => /^(interrupt|force)/.test(call)), [`interrupt:${stuck}`, `force:${stuck}`]);
  assert.equal(s.chat.sent.length, 1);
  assert.match(s.chat.sent[0]!.message.text!, /won't stop it/);
  s.complete("", "interrupted");
  await s.tick();
  assert.match(sends(s)[0]!, /hello\?[\s\S]*\[watchdog\]/);
});

test("a wrap-up that gets stuck still saves memory before clearing", async () => {
  const s = setup();
  await s.boot();
  await s.brain.startFresh();
  await s.tick();
  await s.pass(47);
  assert.equal(cuts(s).length, 1);
  assert.equal(s.store.get("brain.needsFresh"), null);
  s.complete("NO_REPLY");
  await s.tick();
  assert.equal(s.store.get("brain.needsFresh"), "1");
});

test("a final message can place files between its text", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "show me", "m1");
  await s.tick();
  s.complete("before\n![inline](C:\\shots\\a.png)\nafter");
  await s.tick();
  const { message } = s.chat.sent[0]!;
  assert.equal(message.text, "before\n\nafter");
  assert.deepEqual(message.parts?.map((part) => Object.keys(part)[0]), ["text", "file", "text"]);
  assert.equal(message.files!.length, 1);
});

const today = (): string => `Assistant ${localDate()}`;
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 5));
const old = { id: "g1", name: "Assistant 2026-01-02", icon: { kind: "lucide", name: "star", color: "red" } };

const running = async (title: string, group: { threadId: string; group: ThreadGroup }[] = [], startedAt = Date.now()) => {
  const s = setup();
  s.store.set("brain.thread", "main");
  s.store.set("brain.startedAt", String(startedAt));
  Object.assign(s.titles, { title, group });
  await s.tick();
  await settle();
  return s;
};

test("a new thread gets today's date and nothing to rename", async () => {
  const s = setup();
  await s.boot();
  await settle();
  assert.equal(s.titles.title, today());
  assert.deepEqual(s.titles.renamed, []);
});

test("clearing the context puts today's date on the thread and its group", async () => {
  const s = await running("Assistant 2026-01-02", [{ threadId: "main", group: old }], new Date(2026, 0, 2, 12).getTime());
  assert.deepEqual(s.titles.renamed, []);
  await s.brain.startFresh();
  await s.tick();
  s.complete("NO_REPLY");
  await s.tick();
  s.brain.enqueue("message", "private", "hi", "m1");
  await s.tick();
  await s.tick();
  await settle();
  assert.ok(s.calls.some((call) => call.startsWith("fresh:main")));
  assert.deepEqual(s.titles.renamed, [["main", today()], ["main", { ...old, name: today() }]]);
});

test("an old date is fixed at startup, once, by when the context was last cleared", async () => {
  const s = await running("Assistant 2026-01-02", [], new Date(2026, 4, 6, 0, 30).getTime());
  assert.deepEqual(s.titles.renamed, [["main", "Assistant 2026-05-06"]]);
  await s.pass(60);
  assert.equal(s.titles.renamed.length, 1);
  assert.deepEqual((await running("Assistant")).titles.renamed, [["main", today()]]);
});

test("a title or group name the owner picked is left alone, each by itself", async () => {
  const mine = await running("My helper", [{ threadId: "main", group: old }, { threadId: "job", group: old }]);
  assert.deepEqual(mine.titles.renamed, [["main", { ...old, name: today() }], ["job", { ...old, name: today() }]]);
  const group = { id: "g1", name: "Assistant stuff" };
  const named = await running("Assistant 2026-01-02", [{ threadId: "main", group }, { threadId: "job", group: old }]);
  assert.deepEqual(named.titles.renamed, [["main", today()]]);
});

test("a rename that fails is logged once, retried a little and never stops a turn", async () => {
  const s = setup();
  s.store.set("brain.thread", "main");
  s.store.set("brain.startedAt", String(Date.now()));
  Object.assign(s.titles, { title: "Assistant 2026-01-02", fail: true, group: Array.from({ length: 9 }, (_, index) => ({ threadId: `t${index}`, group: old })) });
  s.brain.enqueue("message", "private", "hello", "m1");
  await s.tick();
  assert.ok(s.calls.includes("send:hello"));
  s.complete("hi");
  for (let i = 0; i < 200; i++) {
    await s.tick(60_000);
    if (i % 10 === 0) await settle();
  }
  assert.equal(s.chat.sent[0]!.message.text, "hi");
  assert.equal(s.logs.filter((line) => line.includes("t3 said no")).length, 1);
  assert.ok(s.titles.renamed.length <= 9);
});

test("a rename that hangs doesn't hold up anything", async () => {
  const s = await running("Assistant 2026-01-02");
  s.titles.hang = true;
  s.titles.title = "Assistant 2026-01-03";
  await s.brain.startFresh();
  await s.tick();
  s.complete("NO_REPLY");
  await s.tick();
  s.brain.enqueue("message", "private", "still here", "m1");
  await s.tick();
  s.complete("NO_REPLY");
  await s.tick();
  await s.tick();
  assert.ok(s.calls.includes("send:still here"));
});

const steered = async (channel: "private" | "public" | "secret" = "private") => {
  const s = setup();
  await s.boot();
  const before = s.sentRuns().length;
  s.brain.enqueue("message", channel, "is the lamp fixed", "m1");
  await s.tick();
  s.brain.enqueue("message", channel, "oh wait, it's on", "m2");
  await s.tick();
  const [one, two] = s.sentRuns().slice(before) as [string, string];
  const posts = () => s.chat.sent.map((entry) => [entry.channel, entry.message.text, entry.message.replyTo]);
  return Object.assign(s, { one, two, posts });
};

for (const channel of ["private", "public", "secret"] as const) {
  test(`an answer finished before a steered message is posted in ${channel}, and NO_REPLY only silences the second`, async () => {
    const s = await steered(channel);
    s.answer("yes, since tuesday", s.one);
    await s.tick();
    assert.deepEqual(s.posts(), [[channel, "yes, since tuesday", "m1"]]);
    s.hears(s.two);
    s.complete("NO_REPLY");
    await s.tick();
    await s.tick();
    assert.equal(s.chat.sent.length, 1);
  });
}

test("each answer in a run replies to its own message, in order", async () => {
  const s = await steered();
  s.answer("first answer", s.one);
  s.hears(s.two);
  s.complete("second answer");
  await s.tick();
  assert.deepEqual(s.posts(), [["private", "first answer", "m1"], ["private", "second answer", "m2"]]);
});

test("a silent first answer doesn't silence the second", async () => {
  const s = await steered();
  s.answer("NO_REPLY", s.one);
  s.hears(s.two);
  s.complete("second answer");
  await s.tick();
  assert.deepEqual(s.posts(), [["private", "second answer", "m2"]]);
});

test("a steered message read during the work still gets one answer for both", async () => {
  const s = await steered();
  s.hears(s.one, s.two);
  s.complete("one for both");
  await s.tick();
  assert.deepEqual(s.posts(), [["private", "one for both", "m2"]]);
});

test("a run that ends without more text after an early answer posts it once", async () => {
  const s = await steered();
  s.answer("only answer", s.one);
  s.complete("");
  await s.tick();
  await s.tick();
  assert.deepEqual(s.posts(), [["private", "only answer", "m1"]]);
});

test("a restart between two answers repeats and loses nothing", async () => {
  const s = await steered();
  s.answer("first answer", s.one);
  await s.tick();
  s.restart();
  await s.tick();
  s.hears(s.two);
  s.complete("second answer");
  await s.tick();
  s.restart();
  await s.tick();
  assert.deepEqual(s.posts(), [["private", "first answer", "m1"], ["private", "second answer", "m2"]]);
  assert.equal(s.store.get("brain.answers"), null);
});

test("an answer that was finished before a turn failed is still posted", async () => {
  const s = await steered("secret");
  s.answer("first answer", s.one);
  s.complete("half a thought", "failed");
  await s.tick();
  assert.deepEqual(s.posts().map(([channel, , reply]) => [channel, reply]), [["secret", "m1"], ["secret", "m2"]]);
  assert.match(s.chat.sent[1]!.message.text!, /died on me/);
});

test("an answer that was finished before usage ran out isn't repeated by the resumed turn", async () => {
  const s = await steered();
  s.answer("first answer", s.one);
  const failed = s.limit(Date.now() + 3_600_000);
  await s.tick();
  assert.deepEqual(s.posts()[0], ["private", "first answer", "m1"]);
  assert.match(s.chat.sent[1]!.message.text!, /out of claude usage/);
  s.resume(failed);
  await s.tick();
  s.complete("second answer");
  await s.tick();
  await s.tick();
  assert.deepEqual(s.posts().slice(2), [["private", "second answer", "m2"]]);
});

test("an answer that was finished before a turn got stuck is posted once", async () => {
  const s = await steered();
  s.answer("first answer", s.one);
  await s.pass(50);
  assert.equal(s.posts().filter(([, text]) => text === "first answer").length, 1);
  assert.ok(s.calls.some((call) => call.startsWith("interrupt:")));
  assert.ok(s.posts().some(([, text]) => /got stuck/.test(text!)));
});

test("a steered message that got its own turn leaves the first answer with the first message", async () => {
  const s = setup();
  await s.boot();
  s.setLateSteer(true);
  const before = s.sentRuns().length;
  s.brain.enqueue("message", "private", "is the lamp fixed", "m1");
  await s.tick();
  s.brain.enqueue("message", "private", "oh wait, it's on", "m2");
  await s.tick();
  const [one, two] = s.sentRuns().slice(before) as [string, string];
  s.hears(one);
  s.complete("first answer");
  s.rerun(two);
  await s.tick();
  s.hears(two);
  s.complete("second answer");
  await s.tick();
  assert.deepEqual(s.chat.sent.map((entry) => [entry.message.text, entry.message.replyTo]), [["first answer", "m1"], ["second answer", "m2"]]);
});

test("an answer to something typed in t3 before the first discord message stays in t3", async () => {
  const s = await steered();
  s.answer("for t3 only", "typed in t3");
  s.answer("first answer", s.one);
  s.hears(s.two);
  s.complete("second answer");
  await s.tick();
  assert.deepEqual(s.posts().map(([, text]) => text), ["first answer", "second answer"]);
});

test("an early answer that can't be posted is logged and doesn't stop the next one", async () => {
  const s = await steered();
  const send = s.chat.send.bind(s.chat);
  const tried = refuse(s.chat);
  s.answer("first answer", s.one);
  await s.tick();
  await s.tick();
  assert.deepEqual(tried, ["private"]);
  assert.ok(s.logs.some((line) => line.includes("no access")));
  s.chat.send = send;
  s.hears(s.two);
  s.complete("second answer");
  await s.tick();
  assert.deepEqual(s.posts(), [["private", "second answer", "m2"]]);
});

test("a backlog too long for one T3 message goes out in parts, in order and without losing any", async () => {
  const s = setup();
  await s.boot();
  for (let index = 0; index < 30; index++) s.brain.enqueue("event", "private", `<${index}>${"x".repeat(8_000)}`);
  for (let round = 0; round < 3; round++) {
    await s.tick();
    s.complete("NO_REPLY");
  }
  const sends = s.calls.filter((call) => call.startsWith("send:"));
  assert.equal(sends.length, 3);
  assert.ok(sends.every((call) => call.length < 120_000));
  assert.deepEqual(sends.join("").match(/<\d+>/g), Array.from({ length: 30 }, (_, index) => `<${index}>`));
});
