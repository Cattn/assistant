import type { Channel, Store } from "../db.ts";
import { oneLine, truncate, untrusted } from "../lib/text.ts";
import type { T3Reader, ThreadInfo } from "../t3/reader.ts";

const day = 86_400_000;
const needsYouGrace = 3 * 60_000;
const reportable = new Set(["done", "failed", "needs-you", "idle"]);

interface DigestEntry {
  at: number;
  title: string;
  state: string;
}

export interface WatcherDeps {
  store: Store;
  reader: Pick<T3Reader, "threads" | "thread" | "finalText">;
  digestMinutes: number;
  brainThread: () => string | null;
  emit: (target: Channel, body: string) => void;
}

const describe: Record<string, string> = {
  done: "finished",
  failed: "failed",
  "needs-you": "is waiting on input",
  idle: "stopped without finishing",
};

export class ThreadWatcher {
  private readonly deps: WatcherDeps;
  private readonly seen = new Map<string, string>();
  private readonly digest = new Map<string, DigestEntry>();
  private primed = false;

  constructor(deps: WatcherDeps) {
    this.deps = deps;
  }

  tick(now = Date.now()): void {
    this.checkWatched();
    this.checkOthers(now);
    this.flushDigest(now);
  }

  private checkWatched(): void {
    for (const watch of this.deps.store.watches()) {
      const thread = this.deps.reader.thread(watch.thread_id);
      if (!thread) {
        this.deps.store.unwatch(watch.thread_id);
        continue;
      }
      const key = `${thread.runId}:${thread.state}`;
      if (key === watch.last_key) continue;
      this.deps.store.setWatchKey(watch.thread_id, key);
      if (reportable.has(thread.state) && thread.runId) this.deps.emit(watch.target, this.report(thread, watch.note));
      if (thread.settled) this.deps.store.unwatch(watch.thread_id);
    }
  }

  private report(thread: ThreadInfo, note: string): string {
    const text = thread.runId && thread.state !== "needs-you" ? this.deps.reader.finalText(thread.runId) : "";
    return [
      `[thread ${describe[thread.state]}] "${oneLine(thread.title, 100)}" (${thread.threadId})`,
      note ? `your note when you started watching it: ${note}` : "",
      thread.prs.length ? `prs: ${thread.prs.map((pr) => `${pr.url} (${pr.state})`).join(", ")}` : "",
      text ? `its last message:\n${untrusted("agent thread", truncate(text, 2_500))}` : "",
      "tell them what matters in your own words, or NO_REPLY if it isn't worth a message.",
    ].filter(Boolean).join("\n");
  }

  private checkOthers(now: number): void {
    const watched = new Set(this.deps.store.watches().map((watch) => watch.thread_id));
    for (const thread of this.deps.reader.threads(now - day)) {
      if (thread.threadId === this.deps.brainThread() || watched.has(thread.threadId)) continue;
      const key = `${thread.runId}:${thread.state}`;
      const previous = this.seen.get(thread.threadId);
      if (previous === key) continue;
      this.seen.set(thread.threadId, key);
      this.digest.delete(thread.threadId);
      if (!this.primed || thread.settled || thread.createdBy !== "user") continue;
      if (thread.state === "done" || thread.state === "failed" || thread.state === "needs-you") {
        this.digest.set(thread.threadId, { at: now, title: oneLine(thread.title, 100), state: thread.state });
      }
    }
    this.primed = true;
  }

  private flushDigest(now: number): void {
    if (!this.digest.size || this.deps.digestMinutes <= 0) return;
    const entries = [...this.digest];
    const due = entries.some(([, entry]) =>
      now - entry.at >= (entry.state === "needs-you" ? needsYouGrace : this.deps.digestMinutes * 60_000));
    if (!due) return;
    this.digest.clear();
    this.deps.emit("private", [
      "[thread digest] threads they started themselves that changed recently:",
      ...entries.map(([id, entry]) => `- "${entry.title}" ${describe[entry.state]} (${id})`),
      "they may have seen these already. only post if something looks stuck, failed, or genuinely useful to know. otherwise NO_REPLY.",
    ].join("\n"));
  }
}
