import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { guestTools } from "../src/brain/guest.ts";
import type { GuestDeps } from "../src/brain/guest.ts";
import { type CommandDeps, runCommand } from "../src/commands.ts";
import { repoRoot } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { MoveBack, safeOrigin } from "../src/t3/move-back.ts";
import { FakeChat, message, ownerId, strangerId, tempDir, thread, unused } from "./helpers.ts";

const secret = "very-secret-sign-in";
const studio = { environmentId: "e1", label: "Studio" };

const setup = async () => {
  const dataDir = tempDir();
  const state = { id: "e1", scope: "orchestration:operate", ticket: 401, forms: [] as URLSearchParams[], bearers: [] as unknown[] };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const reply = (body: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.url === "/.well-known/t3/environment") return reply({ environmentId: state.id, label: "a name it picked" });
    if (request.url === "/oauth/token") {
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      state.forms.push(form);
      return form.get("subject_token") === "CODE" ? reply({ access_token: secret, expires_in: 1_000, scope: state.scope }) : reply({ token: secret }, 401);
    }
    state.bearers.push(request.headers.authorization);
    reply({ secret }, state.ticket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const file = join(dataDir, "t3-move-back.json");
  const moveBack = new MoveBack({ environmentId: async () => "here", links: async () => [studio] }, dataDir);
  return { state, server, origin, file, moveBack };
};

test("the sign-in asks for one scope, is kept private and never shows up in an error, output or log", async () => {
  const s = await setup();
  const said: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((text: string | Uint8Array, ...rest: never[]) => { said.push(String(text)); return write.call(process.stdout, text, ...rest); }) as typeof write;
  const fails = async (work: () => Promise<unknown>, expected: RegExp): Promise<void> => {
    const error = await work().then(() => assert.fail("it worked"), (reason: Error) => reason);
    assert.match(error.message, expected);
    said.push(`${error.message}\n${error.stack}\n${JSON.stringify(error)}\n${String(error.cause)}`);
  };
  const move = () => s.moveBack.move("t1", studio);
  const store = new Store(":memory:");
  const deps = {
    config: { homeDir: "", t3Home: "", ownerId }, store, chat: new FakeChat(), reader: { thread: () => null, projects: () => [] }, brainThread: () => null, moveBack: s.moveBack,
    linked: { links: async () => [studio], environmentId: async () => "here", linkedThread: async () => ({ thread: thread(), finalText: "" }), adopt: unused },
  } as unknown as CommandDeps;
  const command = () => runCommand(deps, { argv: ["move", "t1", "--from", "studio"], stdin: "", cwd: "" });
  try {
    await fails(command, /isn't set up[\s\S]*setup\.ts move-back/);
    await fails(() => s.moveBack.signIn(s.origin, async () => "WRONG"), /refused the pairing code/);
    s.state.scope = "orchestration:operate orchestration:read";
    await fails(() => s.moveBack.signIn(s.origin, async () => "CODE"), /nothing was saved/);
    assert.ok(!existsSync(s.file));
    s.state.scope = "orchestration:operate";
    said.push(JSON.stringify(await s.moveBack.signIn(s.origin, async () => "CODE")));
    assert.deepEqual(s.state.forms.map((form) => form.get("scope")), ["orchestration:operate", "orchestration:operate", "orchestration:operate"]);
    assert.equal(s.state.forms[0]!.get("client_label"), "Discord assistant (move back)");
    if (process.platform !== "win32") assert.equal(statSync(s.file).mode & 0o777, 0o600);
    await fails(command, /doesn't accept the bot's sign-in[\s\S]*move-back http/);
    assert.deepEqual(s.state.bearers, [`Bearer ${secret}`]);
    s.state.ticket = 502;
    await fails(move, /can't take requests right now/);
    s.state.id = "e9";
    await fails(move, /Another T3 Code answers/);
    assert.equal(s.state.bearers.length, 2);
    const saved = readFileSync(s.file, "utf8");
    assert.ok(saved.includes(secret));
    writeFileSync(s.file, saved.replace(/"expiresAt":\d+/, '"expiresAt":1'));
    await fails(move, /expired[\s\S]*move-back http/);
    writeFileSync(s.file, `${secret}${saved}`);
    await fails(move, /can't be read/);
    assert.ok(!said.join("\n").includes(secret));
  } finally {
    process.stdout.write = write;
    s.server.close();
  }
});

test("a machine that isn't linked never gets the pairing code", async () => {
  const s = await setup();
  s.state.id = "e9";
  try {
    await assert.rejects(s.moveBack.signIn(s.origin, unused), /isn't linked to this machine/);
  } finally {
    s.server.close();
  }
});

test("credentials only go over https, or http nearby", () => {
  for (const address of ["https://studio.example.com/pair?x=1", "http://localhost:3773", "http://127.0.0.1:1", "http://192.168.1.5:3773", "http://172.20.0.1", "http://studio.tail1.ts.net"]) assert.equal(safeOrigin(address), new URL(address).origin);
  for (const address of ["http://example.com", "http://8.8.8.8", "http://172.32.0.1", "http://10.evil.com", "http://evilts.net", "file:///etc/passwd", "studio"]) assert.throws(() => safeOrigin(address));
});

test("the setup command wants the owner's own terminal", () => {
  const result = spawnSync(process.execPath, ["scripts/setup.ts", "move-back", "http://127.0.0.1:1"], { cwd: repoRoot, input: "CODE\n", encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /in their own terminal/);
});

test("guests and trusted people can't move threads", async () => {
  const store = new Store(":memory:");
  const deps: GuestDeps = {
    config: { dataDir: ".", ownerName: "Robin", guest: { model: "m", claudeHome: ".", perPersonPer10Min: 6, perHour: 40 } },
    ownerId, botId: () => "bot", store, chat: new FakeChat(), tellBrain: () => undefined, publicActivity: async () => "", projectStatus: async () => "", log: () => undefined,
  };
  store.seePerson(strangerId, "stranger", "Stranger");
  for (const tier of ["known", "trusted"] as const) {
    store.setTier(strangerId, tier);
    for (const tool of guestTools(deps, store.person(strangerId)!, message())) assert.doesNotMatch(`${tool.name} ${tool.description}`, /\bmove|machine|sign-in/i);
  }
  for (const file of ["src/brain/guest.ts", "src/brain/guest-desk.ts", "src/discord/slash.ts", "src/discord/intake.ts"]) assert.doesNotMatch(readFileSync(join(repoRoot, file), "utf8"), /move-back|moveBack|bringThread|moveThread/);
});
