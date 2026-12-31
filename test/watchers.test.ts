import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { CustomWatchers, type NewWatcher } from "../src/brain/watchers.ts";
import { Store } from "../src/db.ts";
import { repoRoot } from "../src/config.ts";
import { Memory } from "../src/memory.ts";
import { tempDir } from "./helpers.ts";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const setup = () => {
  const home = tempDir();
  mkdirSync(join(home, "watchers"));
  const store = new Store(":memory:");
  const events: string[] = [];
  const watchers = new CustomWatchers({ store, home, emit: (_target, body) => events.push(body), log: () => undefined, batchMs: 50 });
  const add = (name: string, code: string, values: Partial<NewWatcher> = {}) => {
    writeFileSync(join(home, "watchers", `${name}.mjs`), code);
    watchers.add({ name, command: `node watchers/${name}.mjs`, everyMs: 60_000, forMs: 3_600_000, note: "a note", target: "private", repeat: false, ...values });
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(check(), "timed out");
  };
  const runAgain = async (name: string) => {
    store.updateWatcher(name, { next_at: 0 });
    watchers.tick();
    await until(() => store.watcher(name)?.next_at !== 0);
  };
  return { home, store, events, watchers, add, until, runAgain };
};

test("a repeating watcher is silent until it prints, and doesn't repeat itself", async () => {
  const s = setup();
  s.add("file", `import { existsSync, readFileSync } from "node:fs"; if (existsSync("flag")) console.log(readFileSync("flag", "utf8"));`);
  await s.runAgain("file");
  assert.equal(s.events.length, 0);
  writeFileSync(join(s.home, "flag"), "it <changed>");
  await s.runAgain("file");
  await s.runAgain("file");
  assert.equal(s.events.length, 1);
  assert.match(s.events[0]!, /\[watcher file\] you set this up for: a note\n<untrusted source="watcher output">\nit &lt;changed&gt;/);
});

test("DONE ends a watcher, and state survives between runs", async () => {
  const s = setup();
  s.add("count", `import { existsSync, readFileSync, writeFileSync } from "node:fs"; const f = process.env.WATCH_STATE; const n = existsSync(f) ? Number(readFileSync(f, "utf8")) + 1 : 1; writeFileSync(f, String(n)); if (n === 2) console.log("second\\nDONE");`);
  await s.runAgain("count");
  s.store.updateWatcher("count", { next_at: 0 });
  s.watchers.tick();
  await s.until(() => s.events.length === 1);
  assert.match(s.events[0]!, /finished[\s\S]*second/);
  assert.ok(!s.events[0]!.includes("DONE"));
  assert.equal(s.store.watchers().length, 0);
});

test("a long-running watcher reports as it goes and ends when it exits", async () => {
  const s = setup();
  s.add("wait", `import { existsSync } from "node:fs"; console.log("one"); const wait = setInterval(() => { if (existsSync("go")) { clearInterval(wait); console.log("two"); } }, 20);`, { everyMs: null });
  s.watchers.tick();
  await s.until(() => s.events.length > 0);
  assert.match(s.events[0]!, /one/);
  assert.equal(s.store.watchers().length, 1);
  writeFileSync(join(s.home, "go"), "");
  await s.until(() => s.store.watchers().length === 0);
  // The last line comes with the exit, or just before it when the process takes a while to end.
  assert.match(s.events.at(-1)!, /finished/);
  assert.equal(s.events.join("\n").match(/two/g)?.length, 1);
});

test("three failures pause it with the error", async () => {
  const s = setup();
  s.add("broken", `throw new Error("kaput");`);
  for (let i = 0; i < 3; i++) await s.runAgain("broken");
  assert.equal(s.events.length, 1);
  assert.match(s.events[0]!, /failed 3 times[\s\S]*kaput/);
  assert.equal(s.store.watcher("broken")!.paused, 1);
});

test("a noisy watcher gets paused", async () => {
  const s = setup();
  s.add("noisy", `setInterval(() => console.log(Date.now()), 60);`, { everyMs: null });
  s.watchers.tick();
  await s.until(() => s.store.watcher("noisy")?.paused === 1);
  assert.equal(s.events.length, 13);
  assert.match(s.events.at(-1)!, /12 times in an hour/);
});

test("stopping one kills everything it started", async () => {
  const s = setup();
  s.add("tree", `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs"; const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); writeFileSync("pid", String(c.pid)); setInterval(() => {}, 1000);`, { everyMs: null });
  s.watchers.tick();
  await s.until(() => existsSync(join(s.home, "pid")) && readFileSync(join(s.home, "pid"), "utf8") !== "");
  const pid = Number(readFileSync(join(s.home, "pid"), "utf8"));
  assert.ok(s.watchers.remove("tree"));
  await s.until(() => !alive(pid));
  assert.equal(s.events.length, 0);
});

test("force-killing the bot leaves nothing running", async () => {
  const s = setup();
  const pidFile = join(s.home, "pid");
  writeFileSync(join(s.home, "script.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync("pid", String(process.pid)); setInterval(() => {}, 1000);`);
  const module = pathToFileURL(join(repoRoot, "src", "brain", "watchers.ts")).href;
  writeFileSync(join(s.home, "parent.mjs"), `import { spawnHost } from ${JSON.stringify(module)}; spawnHost("node script.mjs", ${JSON.stringify(s.home)}, {}); setInterval(() => {}, 1000);`);
  const parent = spawn(process.execPath, [join(s.home, "parent.mjs")], { stdio: "ignore", windowsHide: true });
  await s.until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "");
  parent.kill("SIGKILL");
  await s.until(() => !alive(Number(readFileSync(pidFile, "utf8"))));
});

test("watchers expire, and bad ones are refused", () => {
  const s = setup();
  s.add("old", "", { forMs: 1_000 });
  s.watchers.tick(Date.now() + 2_000);
  assert.match(s.events[0]!, /time limit/);
  assert.throws(() => s.add("fast", "", { everyMs: 1_000 }), /30s/);
  assert.throws(() => s.watchers.add({ name: "Bad Name", command: "x", everyMs: null, forMs: 1, note: "", target: "private", repeat: false }), /lowercase/);
});

test("leftover watcher scripts are flagged", async () => {
  const home = tempDir();
  let commands = ["node watchers/used.mjs"];
  const memory = new Memory(home, () => commands);
  await memory.scaffold({ owner: "x", cli: "x" });
  writeFileSync(join(home, "watchers", "used.mjs"), "");
  assert.deepEqual(memory.lint(), []);
  commands = [];
  assert.match(memory.lint().join(), /used\.mjs isn't used/);
});
