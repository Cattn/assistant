import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../config.ts";
import type { CustomWatcher, Store, Target } from "../db.ts";
import { truncate, untrusted } from "../lib/text.ts";
import { clock } from "../lib/time.ts";

const hour = 3_600_000;
const maxWatchers = 20;
const maxFailures = 3;
const wakesPerHour = 12;
const pollTimeout = 120_000;
const maxOutput = 20_000;
const healthyAfter = 10 * 60_000;

export interface CustomWatchersDeps {
  store: Store;
  home: string;
  emit: (target: Target, body: string) => void;
  log: (message: string) => void;
  batchMs?: number;
}

export interface NewWatcher {
  name: string;
  command: string;
  everyMs: number | null;
  forMs: number;
  note: string;
  target: Target;
  repeat: boolean;
}

interface Running {
  child: ChildProcessWithoutNullStreams;
  stopped: boolean;
}

export const stateFile = (home: string, name: string): string => join(home, "watchers", ".state", `${name}.json`);

export const spawnHost = (command: string, cwd: string, env: Record<string, string>): ChildProcessWithoutNullStreams =>
  spawn(process.execPath, [join(repoRoot, "src", "watch-host.ts"), command], {
    cwd, windowsHide: true, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env },
  });

export class CustomWatchers {
  private readonly deps: CustomWatchersDeps;
  private readonly running = new Map<string, Running>();

  constructor(deps: CustomWatchersDeps) {
    this.deps = deps;
  }

  add(input: NewWatcher, now = Date.now()): void {
    const { store } = this.deps;
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(input.name)) throw new Error("Names are 2 to 40 lowercase letters, numbers and dashes.");
    if (!input.command.trim()) throw new Error("Missing --run.");
    if (input.everyMs !== null && input.everyMs < 30_000) throw new Error("--every can't be under 30s.");
    if (input.forMs > 90 * 24 * hour) throw new Error("--for can't be over 90d.");
    const exists = store.watcher(input.name);
    if (!exists && store.watchers().length >= maxWatchers) throw new Error(`There are already ${maxWatchers} watchers. Stop one first.`);
    if (exists) this.remove(input.name);
    store.saveWatcher({
      name: input.name, command: input.command.trim(), every_ms: input.everyMs, note: input.note, target: input.target,
      repeat: input.repeat ? 1 : 0, expires_at: now + input.forMs, paused: 0, failures: 0, last_output: "", next_at: now,
    });
  }

  remove(name: string): boolean {
    this.kill(name);
    rmSync(stateFile(this.deps.home, name), { force: true });
    return this.deps.store.removeWatcher(name);
  }

  resume(name: string, now = Date.now()): boolean {
    if (!this.deps.store.watcher(name)) return false;
    this.deps.store.updateWatcher(name, { paused: 0, failures: 0, next_at: now });
    return true;
  }

  describe(): string {
    return this.deps.store.watchers().map((watcher) => {
      const kind = watcher.every_ms === null ? "stays running" : `every ${Math.round(watcher.every_ms / 1_000) < 120 ? `${Math.round(watcher.every_ms / 1_000)}s` : `${Math.round(watcher.every_ms / 60_000)}m`}`;
      const state = watcher.paused ? "paused" : this.running.has(watcher.name) ? "running" : "waiting";
      return `- ${watcher.name} · ${kind} · ${state} · until ${clock(watcher.expires_at)}${watcher.note ? ` · ${watcher.note}` : ""}`;
    }).join("\n");
  }

  tick(now = Date.now()): void {
    for (const watcher of this.deps.store.watchers()) {
      if (now >= watcher.expires_at) {
        this.remove(watcher.name);
        this.emit(watcher, "it reached its time limit and was removed. add it again if it's still needed, otherwise delete its script.");
        continue;
      }
      if (watcher.paused || this.running.has(watcher.name) || now < watcher.next_at) continue;
      this.start(watcher);
    }
  }

  stopAll(): void {
    for (const name of [...this.running.keys()]) this.kill(name);
  }

  private kill(name: string): void {
    const running = this.running.get(name);
    if (!running) return;
    running.stopped = true;
    this.running.delete(name);
    running.child.stdin.end();
    setTimeout(() => running.child.kill(), 5_000).unref();
  }

  private start(watcher: CustomWatcher): void {
    const { store, home, log } = this.deps;
    mkdirSync(join(home, "watchers", ".state"), { recursive: true });
    const child = spawnHost(watcher.command, home, { WATCH_NAME: watcher.name, WATCH_STATE: stateFile(home, watcher.name) });
    const running: Running = { child, stopped: false };
    this.running.set(watcher.name, running);
    const startedAt = Date.now();
    const streaming = watcher.every_ms === null;
    let output = "";
    let errors = "";
    let timedOut = false;
    let batch: NodeJS.Timeout | undefined;
    const flush = (): void => {
      clearTimeout(batch);
      batch = undefined;
      const end = output.lastIndexOf("\n") + 1;
      const text = output.slice(0, end).trim();
      output = output.slice(end);
      if (text && !running.stopped) this.report(watcher, text);
    };
    const timeout = streaming ? undefined : setTimeout(() => {
      timedOut = true;
      child.stdin.end();
    }, pollTimeout);

    child.stdin.on("error", () => undefined);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output = (output + chunk).slice(-maxOutput);
      if (streaming) batch ??= setTimeout(flush, this.deps.batchMs ?? 2_000);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (errors = (errors + chunk).slice(-2_000)));
    child.once("error", (error) => (errors = error.message));
    child.once("close", (code) => {
      clearTimeout(timeout);
      clearTimeout(batch);
      if (running.stopped) return;
      this.running.delete(watcher.name);
      const current = store.watcher(watcher.name);
      if (!current) return;
      const text = output.trim();
      if (code === 0) this.succeeded(current, text);
      else {
        if (streaming && text) this.report(current, text);
        this.failed(current, timedOut ? "it ran for over 2 minutes" : errors.trim() || `exit code ${code}`, Date.now() - startedAt);
      }
      log(`Watcher ${watcher.name} ${code === 0 ? "ran" : `failed (${code})`}`);
    });
  }

  private succeeded(watcher: CustomWatcher, output: string): void {
    const { store } = this.deps;
    const finished = watcher.every_ms === null || /(^|\n)DONE$/.test(output);
    const text = output.replace(/(^|\n)DONE$/, "").trim();
    if (finished) {
      this.remove(watcher.name);
      this.emit(watcher, `it finished and was removed. delete its script if nothing else uses it.${text ? `\n${untrusted("watcher output", truncate(text, 4_000))}` : ""}`);
      return;
    }
    store.updateWatcher(watcher.name, { failures: 0, last_output: text, next_at: Date.now() + watcher.every_ms! });
    if (text && (watcher.repeat || text !== watcher.last_output)) this.report(watcher, text);
  }

  private failed(watcher: CustomWatcher, reason: string, ranFor: number): void {
    const failures = (ranFor > healthyAfter ? 0 : watcher.failures) + 1;
    const pause = failures >= maxFailures;
    this.deps.store.updateWatcher(watcher.name, { failures, paused: pause ? 1 : 0, next_at: Date.now() + (watcher.every_ms ?? 30_000 * failures) });
    if (pause) this.emit(watcher, `it failed ${failures} times in a row and is paused. fix it and run \`watcher resume ${watcher.name}\`, or stop it.\n${untrusted("watcher error", truncate(reason, 1_500))}`);
  }

  private report(watcher: CustomWatcher, text: string): void {
    if (!this.deps.store.consume(`watcher:${watcher.name}`, wakesPerHour, hour)) {
      this.kill(watcher.name);
      this.deps.store.updateWatcher(watcher.name, { paused: 1 });
      this.emit(watcher, `it woke you ${wakesPerHour} times in an hour, so it's paused. make it pickier, then run \`watcher resume ${watcher.name}\`, or stop it.`);
      return;
    }
    this.emit(watcher, untrusted("watcher output", truncate(text, 4_000)));
  }

  private emit(watcher: CustomWatcher, body: string): void {
    this.deps.emit(watcher.target, [
      `[watcher ${watcher.name}]${watcher.note ? ` you set this up for: ${watcher.note}` : ""}`,
      body,
      "do whatever this was for. only post if they'd want to know, otherwise NO_REPLY.",
    ].join("\n"));
  }
}
