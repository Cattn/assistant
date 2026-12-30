import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pick } from "../src/brain/model.ts";
import { OwnerBrain } from "../src/brain/owner.ts";
import { Store } from "../src/db.ts";
import { FakeChat, thread } from "./helpers.ts";

const setup = ({ spare = true } = {}) => {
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
  const hooks = { sending: (): void => undefined };
  const moved = new Map<string, string>();
  let model = { provider: "a", model: "opus" };
  let pick: Pick = { use: "default", urgent: false, reason: "" };
  const limits = new Map<string, number | null>();
  const after = new Map<string, { runId: string; continues: boolean }>();
  const quiet = { at: 1, usageBackAt: null as number | null, broken: false };
  const reader = {
    activity: () => {
      if (quiet.broken) throw new Error("no such column");
      return { at: quiet.at, usageBackAt: quiet.usageBackAt };
    },
    projects: () => (hasProject ? [{ id: "p", title: "Assistant", root: "C:\\home\\" }] : []),
    runForMessage: () => active,
    thread: (id: string) => thread({ threadId: id, ...model, state: active ? "working" : "done", updatedAt: new Date(0).toISOString() }),
    activeRun: () => active,
    whereSentRunWent: (id: string) => moved.get(id) ?? null,
    runStatus: (id: string) => runs.get(id) ?? null,
    finalText: (id: string) => finals.get(id) ?? "",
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
    async start(options: { choice: { model: string } }) {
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
      calls.push("full-access");
    },
    async keepOpen() {},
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
  const brain = new OwnerBrain({
    config: { homeDir: "c:/home", brain: { default: { provider: "a", model: "opus", options: [] }, spare: spare ? { provider: "b", model: "astra", options: [] } : null, spareWhenBehind: 20, usageHub: undefined, rotateHours: 24, rotateIdleMinutes: 45, stuckMinutes: 45 } },
    store, chat, reader, control, pickModel: async () => pick, bootstrap: () => "boot", afterTurn: async () => undefined, log: () => undefined,
  });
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
  return { quiet, stop, pass, hooks, limit, resume, now: () => clock, rerun, setLateSteer: (value: boolean) => (lateSteer = value), store, chat, brain, calls, complete, tick, boot, setDown: (value: boolean) => (down = value), active: () => active, setModel: (provider: string, name: string) => (model = { provider, model: name }), setPick: (use: Pick["use"]) => (pick = { use, urgent: false, reason: "" }) };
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

test("a failed turn is reported", async () => {
  const s = setup();
  await s.boot();
  s.brain.enqueue("message", "private", "hello", "m1");
  await s.tick();
  s.complete("", "failed");
  await s.tick();
  assert.match(s.chat.sent[0]!.message.text!, /died/);
});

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

test("idle sessions rotate after a day", async () => {
  const s = setup();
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
