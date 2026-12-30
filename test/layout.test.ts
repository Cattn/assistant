import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ComponentType, DiscordAPIError, Events, MessageFlags } from "discord.js";
import { arrange, attachmentNames } from "../src/discord/layout.ts";
import { extractMedia, placeFiles, splitInline } from "../src/lib/text.ts";
import { fakeDiscord, tempDir, token } from "./helpers.ts";

const files = (...names: string[]) => {
  const folder = tempDir();
  return names.map((name) => {
    writeFileSync(join(folder, name), "x");
    return join(folder, name);
  });
};

const shape = (payload: Record<string, unknown> | undefined) =>
  (payload?.components as { type: number; content?: string; items?: { media: { url: string } }[]; file?: { url: string } }[] | undefined)?.map((part) => part.content ?? part.file?.url ?? part.items!.map((item) => item.media.url));

test("only ![inline] places a file, normal images still go to the bottom", () => {
  const { text, files: bottom } = extractMedia("one\n![inline](C:\\a.png)\ntwo\n![shot](C:\\b.png)");
  assert.deepEqual(bottom, ["C:\\b.png"]);
  assert.deepEqual(splitInline(text), [{ text: "one" }, { file: "C:\\a.png" }, { text: "two" }]);
  assert.deepEqual(placeFiles("plain", ["b"], (file) => file), { text: "plain", files: ["b"] });
  assert.equal(splitInline("![inline](https://example.com/a.png)"), null);
  assert.deepEqual(placeFiles(text, bottom, (file) => file), {
    text: "one\n\ntwo", files: ["C:\\a.png", "C:\\b.png"], parts: [{ text: "one" }, { file: "C:\\a.png" }, { text: "two" }, { file: "C:\\b.png" }],
  });
});

test("say posts one message with files in place, and history has all the text", async () => {
  const s = fakeDiscord();
  const [a, b, c] = files("a b.png", "clip.mp4", "log.txt");
  await s.run("say", "--reply", "7", "--file", c!, `first ${token}\n![inline](${a})\n![inline](${b})\nthen t3-thread://v2/env/abc`);
  const sent = s.raw.get("100")!;
  assert.equal(s.posts.size, 1);
  assert.equal(sent.flags, MessageFlags.IsComponentsV2);
  assert.equal(sent.content, undefined);
  assert.deepEqual(shape(sent), ["first [redacted]", ["attachment://a_b.png", "attachment://clip.mp4"], "then `Homepage redesign`", "attachment://log.txt"]);
  assert.deepEqual((sent.files as { name: string }[]).map((file) => file.name), ["a_b.png", "clip.mp4", "log.txt"]);
  assert.deepEqual(sent.reply, { messageReference: "7", failIfNotExists: false });
  assert.equal(s.store.message("100")!.body, "first [redacted]\n\nthen `Homepage redesign`");
  assert.match(await s.run("history"), /first[\s\S]*then[\s\S]*attached: a_b\.png, clip\.mp4, log\.txt/);
  assert.equal(s.store.searchMessages("homepage", null, 5).length, 1);
  await assert.rejects(s.run("say", "x ![inline](missing.png)"), /doesn't exist/);
});

test("the secret channel check and file limits come first, and a guest can't place files", async () => {
  const s = fakeDiscord();
  const [a, big] = files("a.png", "big.png");
  writeFileSync(big!, Buffer.alloc(10_000_001));
  s.state.secretVisible = true;
  await assert.rejects(s.run("say", "--channel", "secret", `x ![inline](${a})`), /visible to other people/);
  await assert.rejects(s.run("say", `x ![inline](${big})`), /the limit here is 10 MB/);
  assert.equal(s.posts.size, 0);
  await s.gateway.send("public", { text: `look ![inline](${a})` }, "guest");
  assert.equal(s.raw.get("100")!.components, undefined);
  assert.equal(s.raw.get("100")!.files, undefined);
});

test("what doesn't fit or gets refused falls back to the normal layout", async () => {
  const s = fakeDiscord();
  const [a] = files("a.png");
  const many = Array.from({ length: 5 }, (_, i) => `${i} ${"x".repeat(900)}`).join("\n");
  await s.run("say", `${many}\n![inline](${a})\nend`);
  assert.ok(s.posts.size > 1);
  assert.ok([...s.raw.values()].every((payload) => !payload.components && String(payload.content).length <= 2_000));
  assert.equal(([...s.raw.values()].at(-1)!.files as string[]).length, 1);

  const refused = fakeDiscord();
  refused.state.refuse = new DiscordAPIError({ code: 50035, message: "Invalid Form Body" }, 50035, 400, "POST", "", {});
  await refused.run("say", `one\n![inline](${a})\ntwo`);
  assert.deepEqual([...refused.posts.values()], ["one\n\ntwo"]);
  assert.deepEqual(refused.raw.get("100")!.files, [a]);
  assert.equal(refused.store.message("100")!.layout, null);

  const lost = fakeDiscord();
  lost.state.refuse = new Error("socket hang up");
  await assert.rejects(lost.run("say", `one\n![inline](${a})\ntwo`), /hang up/);
  assert.equal(lost.posts.size, 0);
});

test("a secret split by a picture is still redacted", async () => {
  const s = fakeDiscord();
  const [a] = files("a.png");
  await s.run("say", `key:\n-----BEGIN PRIVATE KEY-----\nabc\n![inline](${a})\ndef\n-----END PRIVATE KEY-----`);
  assert.deepEqual([...s.posts.values()], ["key:\n[redacted]"]);
});

test("the limits on parts are kept", () => {
  const text = { text: "x" };
  const image = { file: "a.png" };
  assert.equal(arrange([]), null);
  assert.equal(arrange(Array.from({ length: 21 }, () => [text, image]).flat()), null);
  assert.equal(arrange(Array.from({ length: 20 }, () => [text, image]).flat())!.length, 40);
  assert.equal(arrange([{ text: "x".repeat(4_001) }]), null);
  assert.deepEqual(arrange(Array.from({ length: 11 }, () => image))!.map((part) => part.type), [ComponentType.MediaGallery, ComponentType.MediaGallery]);
  assert.deepEqual(attachmentNames(["a b.png", "a_b.png", "ü.txt", "???"]), ["a_b.png", "2-a_b.png", "file_.txt", "file_"]);
});

test("a post with files between text can be edited and unsent, and update events don't touch it", async () => {
  const s = fakeDiscord();
  const [a, b] = files("a.png", "b.png");
  await s.run("say", `one\n![inline](${a})\ntwo\n![inline](${b})`);
  await s.run("edit", "100", "just this");
  assert.deepEqual(shape(s.raw.get("100")), ["just this", ["attachment://a.png", "attachment://b.png"]]);
  assert.equal(s.raw.get("100")!.content, undefined);
  await s.run("edit", "100", `now ${token}\n![inline](b.png)\nthen`);
  assert.deepEqual(shape(s.raw.get("100")), ["now [redacted]", ["attachment://b.png"], "then", ["attachment://a.png"]]);
  assert.equal(s.store.message("100")!.body, "now [redacted]\n\nthen");
  await assert.rejects(s.run("edit", "100", "x ![inline](c.png)"), /can't add files/);
  await assert.rejects(s.run("edit", "100", "x".repeat(4_001)), /too long/);
  s.gateway.client.emit(Events.MessageUpdate, {} as never, { id: "100", channelId: "11", content: "", editedTimestamp: 5, author: { id: "bot", bot: true }, attachments: new Map() } as never);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.store.message("100")!.body, "now [redacted]\n\nthen");
  await s.run("say", "plain");
  await assert.rejects(s.run("edit", "101", "x ![inline](a.png)"), /normal post/);
  assert.equal(await s.run("unsend", "100"), "deleted");
  assert.deepEqual([...s.posts.values()], ["plain"]);
});
