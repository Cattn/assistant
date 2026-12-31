import assert from "node:assert/strict";
import { test } from "node:test";
import { Events, GatewayIntentBits } from "discord.js";
import { type GuestDeps, guestPrompt } from "../src/brain/guest.ts";
import { relayAuthor } from "../src/db.ts";
import { fakeDiscord, message, ownerId, strangerId, token } from "./helpers.ts";

const long = (word: string, lines: number) => Array.from({ length: lines }, (_, i) => `${word} ${i} ${"x".repeat(90)}`).join("\n");

test("editing a post changes it in discord, history and search, with the same checks as say", async () => {
  const s = fakeDiscord();
  const link = (await s.run("say", "the relay ships friday")).split(" ").at(-1)!;
  assert.match(await s.run("edit", link, "ships", "monday", token, "see t3-thread://v2/env/abc"), /^edited https:.*\/100$/);
  assert.equal(s.posts.get("100"), "ships monday [redacted] see `Homepage redesign`");
  assert.equal(s.store.message("100")!.body, s.posts.get("100"));
  assert.match(await s.run("history"), /ships monday/);
  assert.equal(s.store.searchMessages("friday", null, 5).length, 0);
  assert.equal(s.store.searchMessages("monday", null, 5).length, 1);
  await s.run("edit", "100", "-");
  assert.equal(s.posts.get("100"), "from stdin");
  await assert.rejects(s.run("edit", "100"), /Missing/);
});

test("thread names stay out of an edited public post", async () => {
  const s = fakeDiscord();
  await s.run("say", "--channel", "public", "hi");
  await s.run("edit", "100", "see t3-thread://v2/env/abc");
  assert.equal(s.posts.get("100"), "see `t3 thread`");
});

test("an unsent post is gone from discord, history, search and what the guest sees", async () => {
  const s = fakeDiscord();
  await s.run("say", "--channel", "public", "wrong channel oops");
  await s.run("say", "--channel", "public", "old words");
  await s.run("edit", "101", "new words");
  assert.equal(await s.run("unsend", "https://discord.com/channels/1/12/100"), "deleted");
  assert.deepEqual([...s.posts.keys()], ["101"]);
  assert.equal(s.store.searchMessages("oops", null, 5).length, 0);
  assert.doesNotMatch(await s.run("history", "--channel", "public"), /oops/);
  await assert.rejects(s.run("show", "100"), /No saved message/);
  const deps: Pick<GuestDeps, "store" | "ownerId" | "botId"> = { store: s.store, ownerId, botId: () => "" };
  const prompt = guestPrompt(deps, s.store.seePerson(strangerId, "stranger", "Stranger"), message({ id: "900", reply_to: "100", created_at: Date.now() + 60_000 }));
  assert.match(prompt, /from="main assistant">new words</);
  assert.doesNotMatch(prompt, /oops|old words/);
});

test("only the brain's own posts can be edited or removed", async () => {
  const s = fakeDiscord();
  await s.gateway.send("public", { text: "guest words" }, "guest");
  const other = [
    message({ id: "1", channel: "private", author_id: ownerId, body: "mine" }),
    message({ id: "2", body: "theirs" }),
    message({ id: "3", channel: "secret", is_bot: 1, author_id: relayAuthor, body: "a note" }),
    message({ id: "4", channel: "secret", is_bot: 1, author_id: "bot", body: "asked whether to trust" }),
  ];
  for (const entry of other) {
    s.store.saveMessage(entry);
    s.posts.set(entry.id, entry.body);
  }
  for (const id of ["100", "1", "2", "3", "4"]) {
    await assert.rejects(s.run("edit", id, "changed"), /isn't one of your own/);
    await assert.rejects(s.run("unsend", id), /isn't one of your own/);
    assert.notEqual(s.posts.get(id), undefined);
    assert.notEqual(s.posts.get(id), "changed");
  }
  await assert.rejects(s.run("unsend", "555"), /No message with that id/);
});

test("a secret post can't be edited while others can see it, but it can be removed", async () => {
  const s = fakeDiscord();
  await s.run("say", "--channel", "secret", "hush");
  s.state.secretVisible = true;
  await assert.rejects(s.run("edit", "100", "more secrets"), /visible to other people/);
  assert.equal(s.posts.get("100"), "hush");
  assert.equal(await s.run("unsend", "100"), "deleted");
  assert.equal(s.posts.size, 0);
});

test("a split post is edited and removed as one, from any of its links", async () => {
  const s = fakeDiscord();
  await s.run("say", "before");
  await s.run("say", long("a", 50));
  const parts = [...s.posts.keys()].slice(1);
  assert.equal(parts.length, 3);
  await assert.rejects(s.run("edit", parts[1]!, long("b", 90)), /needs 5 messages and the post has 3/);
  assert.match(s.posts.get(parts[0]!)!, /^a 0/);
  await s.run("edit", parts[2]!, long("b", 30));
  assert.deepEqual([...s.posts.keys()], ["100", parts[0], parts[1]]);
  assert.match(s.posts.get(parts[0]!)!, /^b 0/);
  assert.equal(s.store.message(parts[2]!), undefined);
  assert.equal(await s.run("unsend", parts[1]!), "deleted, all 2 parts");
  assert.deepEqual([...s.posts.entries()], [["100", "before"]]);
  assert.equal(s.store.history("private", 10).length, 1);
});

test("files stay when a split post gets shorter, and one deleted by hand still leaves history", async () => {
  const s = fakeDiscord();
  await s.gateway.send("private", { text: long("a", 50), files: [import.meta.filename] });
  const parts = [...s.posts.keys()];
  await s.run("edit", parts[0]!, "short now");
  assert.deepEqual([...s.posts.entries()], [[parts[2], "short now"]]);
  s.posts.clear();
  assert.equal(await s.run("unsend", parts[2]!), "deleted");
  assert.equal(s.store.history("private", 10).length, 0);
});

test("only the owner typing in one of the three channels counts, and sending ends it", () => {
  const s = fakeDiscord();
  assert.ok(s.gateway.client.options.intents.has(GatewayIntentBits.GuildMessageTyping));
  const type = (channel: string, user: string) => s.gateway.client.emit(Events.TypingStart, { channel: { id: channel }, user: { id: user } } as never);
  type("11", strangerId);
  type("99", ownerId);
  type("12", strangerId);
  assert.deepEqual(s.typing, []);
  type("13", ownerId);
  const said = { id: "900", channelId: "13", content: "// done", author: { id: ownerId, username: "l", displayName: "l", bot: false }, attachments: new Map(), messageSnapshots: new Map(), createdTimestamp: Date.now() };
  s.gateway.client.emit(Events.MessageCreate, said as never);
  assert.deepEqual(s.typing, [["secret", true], ["secret", false]]);
});
