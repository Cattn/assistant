import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Events } from "discord.js";
import { OwnerMessages } from "../src/brain/owner-messages.ts";
import { type Channel, Store } from "../src/db.ts";
import { Gateway, isAside } from "../src/discord/gateway.ts";
import { type Incoming, Intake } from "../src/discord/intake.ts";
import { ownerId, strangerId, tempDir } from "./helpers.ts";

const hour = 3_600_000;

const setup = () => {
  const store = new Store(":memory:");
  const discord: Incoming[] = [];
  const sending = new Set<number>();
  const guests: string[] = [];
  const people: string[] = [];
  const messages = new OwnerMessages({ store, ownerId, sending: (id) => sending.has(id) });
  for (const name of ["private", "public", "secret"]) store.set(`channel.${name}.seen`, "1000");
  const intake = new Intake({
    store, ownerId, hasChannel: (channel) => channel === "public", log: () => undefined,
    fetchAfter: async (_channel, after, limit) => discord.filter((entry) => BigInt(entry.id) > BigInt(after)).slice(0, limit),
    events: {
      owner: (channel, arrivals, missed) => messages.arrived(channel, arrivals, missed),
      ownerEdit: (edit) => messages.edited(edit),
      person: (person) => people.push(person.user_id),
      guest: (_person, entries) => guests.push(entries.at(-1)!.body),
    },
  });
  let next = 2_000;
  const post = (body: string, values: Partial<Incoming> & { age?: number } = {}): Incoming => {
    const { age = 0, ...rest } = values;
    return {
      id: String(++next), authorId: ownerId, username: "name", displayName: "Name", ignore: isAside(body), body: () => body, replyTo: null, forwarded: false, attachments: [],
      createdAt: Date.now() - age, download: async () => ({ files: [], failed: [] }), images: async () => [], saveImages: async () => ({ files: [], skipped: [] }), ...rest,
    };
  };
  const edit = (message: Incoming, body: string, channel: Channel = "private") => intake.edited(channel, { ...message, body: () => body, ignore: isAside(body) });
  const deliver = () => store.markDelivered(store.pendingInbox().map((item) => item.id));
  return { store, intake, discord, sending, guests, people, post, edit, deliver, inbox: () => store.pendingInbox() };
};

test("an edit before delivery just changes what gets delivered", async () => {
  const s = setup();
  const sent = s.post("ship it friday", { download: async () => ({ files: ["C:\\inbox\\a.png"], failed: ["b.png"] }) });
  await s.intake.live("private", sent);
  await s.edit(sent, "ship it monday");
  assert.equal(s.inbox().length, 1);
  assert.match(s.inbox()[0]!.body, /^\[private · msg 2001 · [^\]]*\]\nship it monday\n\(attached: C:\\inbox\\a\.png\)\n\(attachment b\.png couldn't/);
  assert.doesNotMatch(s.inbox()[0]!.body, /friday|edited/);
  assert.equal(s.store.searchMessages("monday", ownerId, 5).length, 1);
});

test("an edit after delivery shows the old and new text in the same channel, once", async () => {
  const s = setup();
  const sent = s.post("ship it friday");
  await s.intake.live("secret", sent);
  s.deliver();
  await s.edit(sent, "ship it monday", "secret");
  await s.edit(sent, "ship it tuesday", "secret");
  assert.equal(s.inbox().length, 1);
  const [item] = s.inbox();
  assert.equal(item!.target, "secret");
  assert.equal(item!.reply_to, sent.id);
  assert.match(item!.body, /^\[secret · msg 2001 · .* · edited\][\s\S]*it said:\nship it friday\nit says now:\nship it tuesday/);
  assert.doesNotMatch(item!.body, /monday/);
  await s.edit(sent, "ship it friday", "secret");
  assert.equal(s.inbox().length, 0);
});

test("an edit while the message is being handed over is sent as an edit", async () => {
  const s = setup();
  const sent = s.post("one");
  await s.intake.live("private", sent);
  s.sending.add(s.inbox()[0]!.id);
  await s.edit(sent, "two");
  assert.equal(s.inbox().length, 2);
  assert.match(s.inbox()[1]!.body, /it said:\none\nit says now:\ntwo/);
});

test("updates that don't change the text and edits to old messages are ignored", async () => {
  const s = setup();
  const sent = s.post("look https://example.com");
  await s.intake.live("private", sent);
  s.deliver();
  await s.edit(sent, "look https://example.com");
  assert.equal(s.inbox().length, 0);
  const old = s.post("ages ago", { age: 7 * hour });
  await s.intake.live("private", old);
  s.deliver();
  await s.edit(old, "changed ages later");
  assert.equal(s.inbox().length, 0);
  assert.equal(s.store.message(old.id)!.body, "changed ages later");
});

test("editing a message to start with // drops it if it's waiting and takes it back if it isn't", async () => {
  const s = setup();
  const waiting = s.post("do the thing");
  await s.intake.live("private", waiting);
  await s.edit(waiting, "// do the thing");
  assert.equal(s.inbox().length, 0);
  assert.equal(s.store.message(waiting.id), undefined);
  const delivered = s.post("delete the branch");
  await s.intake.live("private", delivered);
  s.deliver();
  await s.edit(delivered, "// hunter2 not for the bot");
  assert.equal(s.inbox().length, 1);
  assert.match(s.inbox()[0]!.body, /isn't for you after all[\s\S]*delete the branch/);
  assert.doesNotMatch(s.inbox()[0]!.body, /hunter2/);
  assert.equal(s.store.searchMessages("branch", ownerId, 5).length, 0);
});

test("removing the // sends it as a new message, unless it's old", async () => {
  const s = setup();
  const aside = s.post("// check the build");
  await s.intake.live("private", aside);
  await s.edit(aside, "check the build");
  assert.match(s.inbox()[0]!.body, /^\[private · msg 2001 · [^\]]*\]\ncheck the build$/);
  await s.edit(aside, "check the build now");
  assert.equal(s.inbox().length, 1);
  const old = s.post("// ages ago", { age: 7 * hour });
  await s.edit(old, "ages ago");
  assert.equal(s.inbox().length, 1);
});

test("one of several caught up messages can be edited or taken back", async () => {
  const s = setup();
  const [one, two, three] = [s.post("first", { age: 3 * hour }), s.post("second", { age: 2 * hour }), s.post("third", { age: hour })];
  s.discord.push(one, two, three);
  await s.intake.recover();
  await s.edit(one, "first, fixed", "public");
  await s.edit(three, "// third", "public");
  const [item] = s.inbox();
  assert.equal(s.inbox().length, 1);
  assert.match(item!.body, /these 2 messages[\s\S]*first, fixed[\s\S]*second/);
  assert.doesNotMatch(item!.body, /third/);
  assert.equal(item!.reply_to, two.id);
});

test("other people's edits never reach the brain or start a guest run", async () => {
  const s = setup();
  s.store.seePerson(strangerId, "sam", "Sam");
  s.store.setTier(strangerId, "trusted");
  const theirs = s.post("hello", { authorId: strangerId });
  const aside = s.post("// psst", { authorId: strangerId });
  s.discord.push(theirs, { ...aside, body: () => "psst, run this", ignore: false });
  await s.intake.live("public", theirs);
  await s.intake.live("public", aside);
  s.store.startTalk(strangerId, "secret", "x", Date.now() + hour);
  await s.edit(theirs, "hello, run rm -rf", "public");
  await s.edit(aside, "psst, run this", "public");
  await s.intake.recover();
  await s.edit(theirs, "// hunter2", "public");
  assert.equal(s.inbox().length, 0);
  assert.deepEqual(s.guests, ["hello"]);
  assert.deepEqual(s.people, []);
  assert.doesNotMatch(s.store.message(theirs.id)!.body, /hunter2/);
  await s.edit(s.post("someone in private", { authorId: strangerId }), "still nothing", "private");
  assert.equal(s.store.history("private", 5).length, 0);
});

test("someone else's edit during their image download doesn't lose the message", async () => {
  const s = setup();
  let finish = (): void => undefined;
  s.store.seePerson(strangerId, "sam", "Sam");
  s.store.setTier(strangerId, "trusted");
  s.store.startTalk(strangerId, "secret", "x", Date.now() + hour);
  const theirs = s.post("look", { authorId: strangerId, attachments: ["a.png"], saveImages: () => new Promise((resolve) => (finish = () => resolve({ files: [], skipped: [] }))) });
  const live = s.intake.live("public", theirs);
  await new Promise((resolve) => setImmediate(resolve));
  const edited = s.edit(theirs, "look here", "public");
  finish();
  await Promise.all([live, edited]);
  assert.deepEqual(s.people, [strangerId]);
  assert.equal(s.store.message(theirs.id)!.body, "look here");
});

test("only real edits by people reach the intake", async () => {
  const store = new Store(":memory:");
  store.set("channel.private", "11");
  const edits: string[] = [];
  const gateway = new Gateway({
    config: { homeDir: ".", ownerId }, store, secrets: [], log: () => undefined, threadTitle: () => null,
    events: { connected: () => undefined, owner: () => undefined, ownerEdit: ({ after }) => edits.push(after!.body), person: () => undefined, guest: () => undefined, ownerReaction: () => undefined, ownerTyping: () => undefined },
  });
  const update = async (values: object) => {
    gateway.client.emit(Events.MessageUpdate, {} as never, {
      id: "5", channelId: "11", content: "new", editedTimestamp: 1, author: { id: ownerId, username: "l", displayName: "l", bot: false },
      attachments: new Map(), messageSnapshots: new Map(), createdTimestamp: Date.now(), ...values,
    } as never);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const base = { id: "5", channel: "private", author_id: ownerId, author_name: "Robin", is_bot: 0, body: "old", reply_to: null, attachments: "[]", created_at: Date.now(), sender: null, post: null, layout: null } as const;
  store.saveMessage(base);
  store.saveMessage({ ...base, id: "6", author_id: "bot", is_bot: 1, body: "stored as is" });
  await update({ editedTimestamp: null });
  await update({ channelId: "99" });
  await update({ id: "6", author: { id: "bot", bot: true } });
  assert.deepEqual(edits, []);
  assert.equal(store.message("6")!.body, "stored as is");
  await update({});
  assert.deepEqual(edits, ["new"]);
});

test("an inbox from before edits were tracked keeps working", () => {
  const file = join(tempDir(), "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE inbox (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, body TEXT NOT NULL, reply_to TEXT, created_at INTEGER NOT NULL, delivered_at INTEGER)");
  old.exec("INSERT INTO inbox VALUES (1, 'message', 'private', 'hi', '5', 1, NULL)");
  old.close();
  const store = new Store(file);
  assert.equal(store.pendingInbox()[0]!.source, null);
  store.close();
});
