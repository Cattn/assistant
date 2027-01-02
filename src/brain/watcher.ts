import type { Place, Store, Watch } from "../db.ts";
import { oneLine, truncate, untrusted } from "../lib/text.ts";
import { type T3Control, T3Refusal } from "../t3/control.ts";
import { arrivedId } from "../t3/linked.ts";
import type { T3Reader, ThreadInfo } from "../t3/reader.ts";

const day = 86_400_000;
const needsYouGrace = 3 * 60_000;
const quietFor = 30 * 60_000;
const shownPrs = 10;
const brokenLink = new Set(["disabled", "unknown_link", "expired", "rejected", "incompatible"]);
const reportable = new Set(["done", "failed", "needs-you", "idle"]);

interface DigestEntry {
  at: number;
  title: string;
  state: string;
}

export interface WatcherDeps {
  store: Store;
  reader: Pick<T3Reader, "threads" | "thread" | "finalText">;
  linked: Pick<T3Control, "linkedThread">;
  digestMinutes: number;
  brainThread: () => string | null;
  isLead?: (threadId: string) => boolean;
  emit(target: Place, body: string): void;
}

const withoutCompact = (thread: ThreadInfo): ThreadInfo => ({ ...thread, ...thread.beforeCompact });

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
  private readonly unread = new Map<string, { since: number; told: boolean }>();
  private readingLinked = false;
  private primed = false;

  constructor(deps: WatcherDeps) {
    this.deps = deps;
  }

  tick(now = Date.now()): void {
    this.checkWatched();
    this.checkOthers(now);
    this.flushDigest(now);
  }

  async checkLinked(now = Date.now()): Promise<void> {
    if (this.readingLinked) return;
    this.readingLinked = true;
    try {
      const watches = this.deps.store.watches().filter((watch) => watch.environment);
      for (const id of this.unread.keys()) if (!watches.some((watch) => watch.thread_id === id)) this.unread.delete(id);
      await Promise.all(watches.map((watch) => this.checkLinkedThread(watch, now)));
    } finally {
      this.readingLinked = false;
    }
  }

  private async checkLinkedThread(asked: Watch, now: number): Promise<void> {
    const result = await this.deps.linked.linkedThread(asked.environment, asked.thread_id).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
    // It can be unwatched or changed while the other machine answers.
    const watch = this.deps.store.watches().find((entry) => entry.thread_id === asked.thread_id && entry.environment === asked.environment);
    if (!watch) return;
    if (result instanceof Error) return this.couldntRead(watch, result, now);
    this.unread.delete(watch.thread_id);
    const handoff = result?.thread.handoff;
    const back = handoff && arrivedId(watch.environment, watch.thread_id, handoff);
    if (back && this.deps.reader.thread(back)) return this.deps.store.moveWatch(watch.thread_id, back, null);
    if (handoff?.state === "pending" || handoff?.state === "departing") return;
    if (result) this.changed(watch, withoutCompact(result.thread), () => result.finalText);
    else this.deps.store.unwatch(watch.thread_id);
  }

  private couldntRead(watch: Watch, error: Error, now: number): void {
    const state = this.unread.get(watch.thread_id) ?? { since: now, told: false };
    this.unread.set(watch.thread_id, state);
    const broken = error instanceof T3Refusal && error.reason !== null && brokenLink.has(error.reason);
    if (state.told || (!broken && now - state.since < quietFor)) return;
    state.told = true;
    this.deps.emit(watch.target, [
      `[linked machine ${broken ? "refused" : "not answering"}] can't check thread ${watch.thread_id} on ${oneLine(watch.environment_label, 60)}`,
      watch.note ? `your note when you started watching it: ${watch.note}` : "",
      untrusted("error", truncate(error.message, 400)),
      `it's still watched, and you'll hear about it once it can be read again.${broken ? " the link probably has to be made again in t3 code, only they can do that." : ""} tell them if it matters, or NO_REPLY.`,
    ].filter(Boolean).join("\n"));
  }

  private checkWatched(): void {
    for (const watch of this.deps.store.watches()) {
      if (watch.environment) continue;
      const found = this.deps.reader.thread(watch.thread_id);
      if (!found) {
        this.deps.store.unwatch(watch.thread_id);
        continue;
      }
      const thread = withoutCompact(found);
      const { handoff } = thread;
      if (handoff?.state === "departed" && handoff.threadId) this.deps.store.moveWatch(watch.thread_id, handoff.threadId, handoff);
      if (handoff && handoff.state !== "failed") continue;
      this.changed(watch, thread, () => (thread.runId ? this.deps.reader.finalText(thread.runId) : ""));
    }
  }

  private changed(watch: Watch, thread: ThreadInfo, finalText: () => string): void {
    const key = `${thread.runId}:${thread.state}`;
    if (key === watch.last_key) return;
    this.deps.store.setWatchKey(watch.thread_id, key);
    if (reportable.has(thread.state) && thread.runId) this.deps.emit(watch.target, this.report(watch, thread, thread.state === "needs-you" ? "" : finalText()));
    if (thread.settled) this.deps.store.unwatch(watch.thread_id);
  }

  private report({ thread_id, note, environment, environment_label }: Watch, thread: ThreadInfo, text: string): string {
    const title = oneLine(thread.title, 100);
    const hidden = thread.prs.length - shownPrs;
    const prs = thread.prs.slice(-shownPrs).map((pr) => `${oneLine(pr.url, 200)} (${oneLine(pr.state, 20)})`).join(", ") + (hidden > 0 ? `, and ${hidden} before these` : "");
    return [
      environment
        ? `[thread ${describe[thread.state]}] ${thread_id} on the linked machine ${oneLine(environment_label, 60)} (environmentId ${environment})\n${untrusted("thread title", title)}`
        : `[thread ${describe[thread.state]}] "${title}" (${thread_id})`,
      thread.state === "failed" && thread.runId ? untrusted("failed run id", thread.runId) : "",
      note ? `your note when you started watching it: ${note}` : "",
      prs ? (environment ? `prs:\n${untrusted("thread prs", prs)}` : `prs: ${prs}`) : "",
      text ? `its last message:\n${untrusted("agent thread", truncate(text, 2_500))}` : "",
      "tell them what matters in your own words, or NO_REPLY if it isn't worth a message.",
    ].filter(Boolean).join("\n");
  }

  private checkOthers(now: number): void {
    const watched = new Set(this.deps.store.watches().map((watch) => watch.thread_id));
    for (const thread of this.deps.reader.threads(now - day).map(withoutCompact)) {
      if (thread.threadId === this.deps.brainThread() || this.deps.isLead?.(thread.threadId) || watched.has(thread.threadId)) continue;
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
