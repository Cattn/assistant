import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DiscordAPIError, MessagePayload } from "discord.js";
import { mentionedIds } from "../src/lib/text.ts";
import { fakeDiscord, ownerId, tempDir } from "./helpers.ts";

const trusted = "200000000000000001";
const known = "200000000000000002";
const blocked = "200000000000000003";
const unseen = "200000000000000004";
const everyone = `<@${ownerId}> <@!${trusted}> <@${known}> <@${blocked}> <@${unseen}> <@&${trusted}> @everyone @here`;

const setup = () => {
  const s = fakeDiscord();
  for (const id of [trusted, known, blocked]) s.store.seePerson(id, `user${id}`, `User ${id}`);
  s.store.setTier(trusted, "trusted");
  s.store.setTier(blocked, "blocked");
  const file = join(tempDir(), "a.png");
  writeFileSync(file, "x");
  const sent = () => [...s.raw.values()] as { content?: string; components?: unknown; allowedMentions?: { parse: string[]; users: string[]; repliedUser: boolean } }[];
  return { ...s, file, sent, pinged: () => sent().map((payload) => payload.allowedMentions?.users ?? []) };
};

test("the brain pings the owner and trusted people, nobody else, no roles and never everyone", async () => {
  const s = setup();
  await s.run("say", "--channel", "public", "--reply", "7", everyone);
  assert.equal(s.sent()[0]!.content, everyone);
  assert.deepEqual(s.sent()[0]!.allowedMentions, { parse: [], users: [ownerId, trusted], repliedUser: true });
  const body = MessagePayload.create({ client: s.gateway.client } as never, { ...s.sent()[0], reply: undefined } as never).resolveBody().body as { allowed_mentions: unknown };
  assert.deepEqual(body.allowed_mentions, { parse: [], users: [ownerId, trusted], replied_user: true });
});

test("the same people are pinged when pictures sit between the text", async () => {
  const s = setup();
  await s.run("say", `${everyone}\n![inline](${s.file})\nand \`<@${ownerId}>`);
  assert.ok(s.sent()[0]!.components);
  assert.deepEqual(s.sent()[0]!.allowedMentions, { parse: [], users: [ownerId, trusted], repliedUser: true });
  s.state.refuse = new DiscordAPIError({ code: 50035, message: "Invalid Form Body" }, 50035, 400, "POST", "", {});
  await s.run("say", `hey <@${trusted}>\n![inline](${s.file})\nbye`);
  assert.equal(s.sent()[1]!.components, undefined);
  assert.deepEqual(s.pinged()[1], [trusted]);
});

test("trust is looked up when posting", async () => {
  const s = setup();
  s.store.setTier(trusted, "known");
  s.store.setTier(known, "trusted");
  await s.run("say", everyone);
  assert.deepEqual(s.pinged(), [[ownerId, known]]);
});

test("the guest, notes and edits ping nobody new", async () => {
  const s = setup();
  await s.gateway.send("public", { text: everyone, replyTo: "7" }, "guest");
  await s.gateway.relay(s.store.person(trusted)!, everyone);
  assert.ok(s.sent().every((payload) => payload.allowedMentions === undefined));
  assert.deepEqual(s.gateway.client.options.allowedMentions, { parse: [], repliedUser: true });
  const id = (await s.run("say", "hello")).match(/(\d+)$/)![1]!;
  await s.run("edit", id, everyone);
  assert.equal(s.posts.get(id), everyone);
  assert.equal((s.raw.get(id) as { allowedMentions?: unknown }).allowedMentions, undefined);
});

test("mentions in code don't count", () => {
  for (const text of ["`<@1>`", "``a ` <@1>``", "```\n<@1>\n```", "```ts\nconst a = `<@1>`;\n```", "\\<@1>", "<@&1>", "@1", "&lt;@1&gt;"]) assert.deepEqual(mentionedIds(text), [], text);
  assert.deepEqual(mentionedIds("`a` <@1> ```\n<@2>\n``` <@!3> <@1> it's ` alone <@4>"), ["1", "3", "4"]);
});

test("each part of a split post pings only who it mentions", async () => {
  const s = setup();
  const long = "word ".repeat(330);
  await s.run("say", `<@${trusted}> ${long}\n${long}\n${long} <@${ownerId}> <@${known}>`);
  assert.equal(s.sent().length, 3);
  assert.deepEqual(s.pinged(), [[trusted], [], [ownerId]]);
});

test("a long code block that gets split pings nobody", async () => {
  const s = setup();
  await s.run("say", `\`\`\`\n${`<@${ownerId}> line\n`.repeat(150)}\`\`\``);
  assert.ok(s.sent().length > 1);
  assert.ok(s.pinged().every((users) => !users.length));
});

test("the list of people to ping stays within discord's limit", async () => {
  const s = setup();
  const ids = Array.from({ length: 150 }, (_, index) => String(300000000000000000n + BigInt(index)));
  for (const id of ids) {
    s.store.seePerson(id, `user${id}`, `User ${id}`);
    s.store.setTier(id, "trusted");
  }
  const [a, b] = [ids.slice(0, 80), ids.slice(80)].map((list) => list.map((id) => `<@${id}>`).join(""));
  await s.run("say", `${a}\n![inline](${s.file})\n${b}`);
  assert.ok(s.sent()[0]!.components);
  assert.equal(s.pinged()[0]!.length, 100);
});
