import assert from "node:assert/strict";
import { test } from "node:test";
import { missedMessages } from "../src/brain/envelope.ts";
import { type GuestDeps, guestPrompt } from "../src/brain/guest.ts";
import { type Channel, type Person, type Place, relayAuthor, Store, type StoredMessage } from "../src/db.ts";
import { type Incoming, Intake, type OwnerArrival } from "../src/discord/intake.ts";
import { message, ownerId, strangerId } from "./helpers.ts";

const minute = 60_000;
const hour = 60 * minute;

const setup = () => {
  const store = new Store(":memory:");
  const discord: Record<string, Incoming[]> = { private: [], public: [], secret: [] };
  const owner: { channel: Place; arrivals: OwnerArrival[]; missed: boolean }[] = [];
  const guests: { person: Person; message: StoredMessage; missed: StoredMessage[] }[] = [];
  const logs: string[] = [];
  let fetches = 0;
  let down: Place[] = [];
  let next = 1_000;
  for (const name of ["private", "public", "secret"]) store.set(`channel.${name}.seen`, "1000");
  const intake = new Intake({
    store, ownerId, hasChannel: () => true, log: (text) => logs.push(text),
    fetchAfter: async (channel, after, limit) => {
      fetches += 1;
      await new Promise((resolve) => setImmediate(resolve));
      if (down.includes(channel)) throw new Error("no internet");
      return discord[channel]!.filter((entry) => BigInt(entry.id) > BigInt(after)).slice(0, limit).reverse();
    },
    events: {
      owner: (channel, arrivals, missed) => {
        owner.push({ channel, arrivals, missed });
        store.enqueue({ kind: "message", target: channel, body: missed ? missedMessages(store, ownerId, arrivals) : arrivals[0]!.message.body });
      },
      ownerEdit: () => assert.fail("unexpected"),
      person: () => assert.fail("unexpected"),
      guest: (person, messages, _images, missed) => guests.push({ person, message: messages.at(-1)!, missed }),
    },
  });
  const post = (channel: Channel, body: string, age = 0, authorId = ownerId, ignore = false): Incoming => {
    const incoming: Incoming = {
      id: String(++next), authorId, username: `user${authorId}`, displayName: `User ${authorId}`, ignore, body: () => body, replyTo: null, forwarded: false, attachments: [],
      createdAt: Date.now() - age, download: async () => ({ files: [], failed: [] }), images: async () => [], saveImages: async () => ({ files: [], skipped: [] }),
    };
    discord[channel]!.push(incoming);
    return incoming;
  };
  return { store, intake, post, owner, guests, logs, setDown: (...channels: Channel[]) => (down = channels), fetches: () => fetches, nextId: () => String(++next) };
};

const bodies = (entry: { arrivals: OwnerArrival[] }) => entry.arrivals.map(({ message: stored }) => stored.body);

test("missed public messages from the owner are picked up", async () => {
  const s = setup();
  s.post("public", "anyone home", hour);
  await s.intake.recover();
  assert.equal(s.owner.length, 1);
  assert.equal(s.owner[0]!.channel, "public");
  assert.equal(s.owner[0]!.missed, true);
});

test("several missed messages become one item per channel, in order, with times", async () => {
  const s = setup();
  s.post("private", "first", 3 * hour);
  s.post("secret", "hush", 2 * hour);
  s.post("private", "second", hour);
  s.post("private", "// not for you", hour, ownerId, true);
  s.post("private", "third", 5 * minute);
  await s.intake.recover();
  const inbox = s.store.pendingInbox();
  assert.deepEqual(inbox.map((item) => item.target), ["private", "secret"]);
  assert.match(inbox[0]!.body, /these 3 messages were sent while you were offline/);
  assert.match(inbox[0]!.body, /sent 3h ago\]\nfirst[\s\S]*sent 1h ago\]\nsecond[\s\S]*sent 5m ago\]\nthird/);
  assert.doesNotMatch(inbox[0]!.body, /hush|not for you/);
  assert.doesNotMatch(inbox[1]!.body, /first/);
});

test("the bot posting before catch-up doesn't hide what was missed", async () => {
  const s = setup();
  s.post("private", "missed me", hour);
  s.store.saveMessage(message({ id: s.nextId(), channel: "private", author_id: "bot", is_bot: 1, body: "a reminder", sender: "brain" }));
  await s.intake.recover();
  assert.deepEqual(s.owner.map(bodies), [["missed me"]]);
});

test("a live message arriving before catch-up doesn't hide older ones", async () => {
  const s = setup();
  s.post("private", "old", hour);
  await s.intake.live("private", s.post("private", "new"));
  await s.intake.recover();
  assert.deepEqual(s.owner.map(bodies).flat().sort(), ["new", "old"]);
});

test("the same message arriving live and through catch-up is handled once", async () => {
  const s = setup();
  const replayed = [s.post("private", "one", 2 * hour), s.post("private", "two", hour)];
  await Promise.all([...replayed.map((entry) => s.intake.live("private", entry)), s.intake.recover(), s.intake.live("private", replayed[0]!)]);
  await s.intake.recover();
  assert.deepEqual(s.owner.map(bodies), [["one", "two"]]);
});

test("more than 50 missed messages all arrive, across pages", async () => {
  const s = setup();
  for (let i = 0; i < 230; i++) s.post("private", `n${i}`, hour);
  await s.intake.recover();
  assert.equal(s.owner.length, 1);
  assert.deepEqual(bodies(s.owner[0]!), Array.from({ length: 230 }, (_, i) => `n${i}`));
  await s.intake.recover();
  assert.equal(s.owner.length, 1);
});

test("one guest's missed messages become one reply with only the recent ones", async () => {
  const s = setup();
  s.post("public", "ancient", 7 * hour, strangerId);
  for (let i = 0; i < 8; i++) s.post("public", `q${i}`, hour, strangerId);
  await s.intake.recover();
  assert.equal(s.guests.length, 1);
  assert.deepEqual(s.guests[0]!.missed.map((entry) => entry.body), ["q3", "q4", "q5", "q6", "q7"]);
  assert.equal(s.store.person(strangerId)!.message_count, 9);
  s.store.saveMessage(message({ id: s.nextId(), author_id: "bot", is_bot: 1, body: "already answered", sender: "brain" }));
  const deps: Pick<GuestDeps, "store" | "ownerId" | "botId"> = { store: s.store, ownerId, botId: () => "bot" };
  const prompt = guestPrompt(deps, s.guests[0]!.person, s.guests[0]!.message, s.guests[0]!.missed);
  assert.match(prompt, /5 messages below came in while the bot was offline/);
  assert.equal(prompt.match(/q7/g)?.length, 1);
  assert.match(prompt, /<their_message[\s\S]*q3[\s\S]*q7/);
  assert.match(prompt, /from="main assistant">already answered/);
});

test("old chatter, blocked people and a big crowd don't get replies", async () => {
  const s = setup();
  s.post("public", "ancient", 7 * hour, "30");
  s.store.seePerson("31", "user31", "User 31");
  s.store.setTier("31", "blocked");
  for (let i = 32; i < 40; i++) s.post("public", "hi", hour, String(i));
  s.post("public", "let me in", minute, "31");
  await s.intake.recover();
  assert.deepEqual(s.guests.map((entry) => entry.person.user_id), ["35", "36", "37", "38", "39"]);
  assert.equal(s.store.history("public", 50).length, 10);
});

test("a failed channel is retried without losing or repeating anything", async () => {
  const s = setup();
  s.post("private", "a", hour);
  s.post("public", "b", hour);
  s.setDown("private");
  await s.intake.recover();
  assert.deepEqual(s.owner.map(bodies), [["b"]]);
  s.setDown();
  await s.intake.recover();
  assert.deepEqual(s.owner.map(bodies), [["b"], ["a"]]);
});

test("waking up holds the brain until catch-up is done, but not forever", async () => {
  const s = setup();
  const start = Date.now();
  assert.equal(s.intake.pulse(start), true);
  await s.intake.recover();
  s.post("private", "while asleep", hour);
  s.setDown("private");
  const woke = start + 8 * hour;
  assert.equal(s.intake.pulse(woke), false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.intake.pulse(woke + 11_000), false);
  s.setDown();
  await s.intake.recover();
  assert.equal(s.intake.pulse(woke + 12_000), true);
  assert.deepEqual(s.owner.map(bodies), [["while asleep"]]);

  s.setDown("private");
  await s.intake.recover(woke + 20_000);
  assert.equal(s.intake.pulse(woke + 25_000), false);
  for (let at = 45_000; at < 140_000; at += 20_000) s.intake.pulse(woke + at);
  assert.equal(s.intake.pulse(woke + 141_000), true);
});

test("a connection that looks alive but isn't still gets swept", async () => {
  const s = setup();
  await s.intake.recover();
  const start = Date.now();
  s.intake.pulse(start);
  s.post("private", "hello?", minute);
  for (let at = 20_000; at <= 80_000; at += 20_000) s.intake.pulse(start + at);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(s.owner.map(bodies), [["hello?"]]);
});

test("without a marker it starts from the last person's message, not the bot's", async () => {
  const s = setup();
  s.store.set("channel.private.seen", null);
  s.store.set("channel.private.since", "900");
  s.store.saveMessage(message({ id: s.nextId(), channel: "private", author_id: ownerId, created_at: Date.now() - 3 * hour }));
  s.post("private", "missed", hour);
  s.store.saveMessage(message({ id: s.nextId(), channel: "private", author_id: "bot", is_bot: 1 }));
  await s.intake.recover();
  assert.deepEqual(s.owner.map(bodies), [["missed"]]);
});

test("a caught up answer it still lists the note, once", () => {
  const store = new Store(":memory:");
  const now = Date.now();
  store.seePerson(strangerId, "stranger", "Stranger");
  store.saveMessage(message({ id: "n1", channel: "secret", is_bot: 1, author_id: relayAuthor, author_name: "Stranger", body: "how does willow work", created_at: now - hour }));
  store.saveRelay({ note_id: "n1", user_id: strangerId, tier: "trusted", public_id: "777" });
  const arrivals = ["Answer it", "please"].map((body, i) => ({ message: message({ id: String(i + 1), channel: "secret", author_id: ownerId, body, created_at: now - 1_000 + i }), files: [], failed: [] }));
  for (const arrival of arrivals) store.saveMessage(arrival.message);
  assert.equal(missedMessages(store, ownerId, arrivals).match(/how does willow work/g)?.length, 1);
});
