import { resolve } from "node:path";
import type { Config } from "../config.ts";
import type { BrainStore, InboxItem, InboxKind, Place, Target, Turn } from "../db.ts";
import type { Chat } from "../discord/chat.ts";
import { errorText } from "../lib/log.ts";
import { extractMedia, isSilent, placeFiles } from "../lib/text.ts";
import { clock } from "../lib/time.ts";
import type { SendReceipt, T3Control } from "../t3/control.ts";
import { isBusy, type T3Reader, type ThreadInfo } from "../t3/reader.ts";
import { Answers, type DueAnswer } from "./answers.ts";
import type { Pick as ModelPick } from "./model.ts";
import { BrainTitles, titleFor } from "./titles.ts";
import { Watchdog } from "./watchdog.ts";

const debounce: Record<InboxKind, number> = { message: 3_000, reaction: 5_000, event: 2_000, talk: 4_000 };
const longestWait = 20_000;
const longestTalkWait = 15_000;
const typingLasts = 10_000;
const typingEvery = 8_000;
const steerGrace = 60_000;
const modelCheckEvery = 10 * 60_000;
const modelSwitchIdle = 10 * 60_000;
const resumeGrace = 10 * 60_000;
const compactPatience = 5 * 60_000;
// T3 refuses messages over 120,000 characters. The rest is room for hints and the notes around a batch.
const longestSend = 100_000;
const wrapUp = [
  "[housekeeping] this thread's context is about to be cleared.",
  "save anything you'd need afterwards that isn't already in memory/ (follow the memory rules in AGENTS.md), then finish with NO_REPLY.",
].join("\n");

const cutNote = (minutes: number): string => [
  `[watchdog] your last turn showed no sign of activity for ${minutes} minutes, so the bot's own watchdog stopped it. that wasn't the owner, even if this session says the user interrupted it, and nobody refused anything.`,
  "a call that was running may or may not have gone through, so check what already happened before you repeat it. commands and subagents from that turn may have stopped too.",
  "messages sent during that turn may not have reached you, `history` shows them. then carry on where you were, or finish with NO_REPLY if nothing is left to do.",
].join("\n");
const leftNote = "(added by code: the bot's own watchdog stopped your last turn because it got stuck twice in a row. that wasn't the owner. they've been told, so leave that job alone unless they ask for it again.)";

const compactedNote = "(added by code: this session was compacted, so here's your memory again as it is now. what came in follows after it.)";

const failedNote = {
  hidden: "that turn died on me (t3 marked it failed). the thread in t3 has the error, say it again and i'll retry",
  public: "something went wrong on my end, so that one didn't work. say it again and i'll retry",
};
const downNote = {
  hidden: "can't reach t3 code right now, is it open? i've got your message and i'll pick it up when it's back",
  public: "can't answer right now. i've got your message and i'll get to it when i can",
};

const compactingNote = {
  hidden: "t3 has been compacting my thread for a while, so i'm holding what came in until it's done. if it looks stuck, stop it in t3",
  public: "this is taking longer than usual. i've got your message and i'll get to it when i can",
};

interface GivenMemory {
  sent: string;
  at: number;
}

interface Limited {
  runId: string;
  threadId: string;
  target: Target;
  replyTo: string | null;
  until: number;
}

interface Steered {
  sent: string;
  into: string;
  threadId: string;
  target: Target;
  replyTo: string | null;
  replyBefore: string | null;
  doneAt: number | null;
}

export interface Identity {
  place: Place;
  project: string;
  title: string;
}

export interface OwnerBrainDeps {
  config: Pick<Config, "homeDir" | "brain">;
  identity?: Identity;
  store: BrainStore;
  chat: Pick<Chat, "send" | "typing">;
  reader: Pick<T3Reader, "projects" | "thread" | "activeRun" | "runForMessage" | "whereSentRunWent" | "runStatus" | "answers" | "messageOf" | "usageLimit" | "runAfter" | "activity" | "groupOf" | "compacting" | "compactedAt">;
  control: Pick<T3Control, "send" | "sendFresh" | "start" | "addProject" | "steer" | "setModel" | "setFullAccess" | "keepOpen" | "interrupt" | "forceStop" | "rename" | "renameGroup">;
  pickModel: (current: ModelPick["use"]) => Promise<ModelPick>;
  bootstrap: () => string;
  memory: () => string;
  afterTurn: (completed: boolean) => Promise<void>;
  hint?: (item: InboxItem) => string | null;
  log: (message: string) => void;
}

const samePath = (a: string, b: string): boolean => {
  const clean = (value: string): string => value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return clean(a) === clean(b);
};

const fitting = (items: InboxItem[], room: number): InboxItem[] => {
  let used = 0;
  const end = items.findIndex((item) => (used += item.body.length + 2) > room);
  return end < 0 ? items : items.slice(0, Math.max(1, end));
};

export class OwnerBrain {
  private readonly deps: OwnerBrainDeps;
  private readonly watchdog: Watchdog;
  private readonly titles: BrainTitles;
  private readonly answers: Answers;
  private flushing = false;
  private retryAt = 0;
  private failures = 0;
  private lastTyping = 0;
  private warnedDown = false;
  private modelCheckedAt = 0;
  private heldSince: number | null = null;
  private readonly sending = new Set<number>();
  private readonly ownerTypedAt = new Map<Place, number>();

  constructor(deps: OwnerBrainDeps) {
    this.deps = deps;
    const { store, reader, control, config, log } = deps;
    this.watchdog = new Watchdog({ store, reader, control, log, limitMs: config.brain.stuckMinutes * 60_000 });
    this.answers = new Answers({ store, reader });
    this.titles = new BrainTitles({ store, reader, control, log });
  }

  get threadId(): string | null {
    return this.deps.store.get("brain.thread");
  }

  enqueue(kind: InboxKind, target: Target, body: string, replyTo: string | null = null): void {
    this.deps.store.enqueue({ kind, target, body, replyTo });
  }

  ownerTyping(channel: Place, typing: boolean, now = Date.now()): void {
    if (typing) this.ownerTypedAt.set(channel, now);
    else this.ownerTypedAt.delete(channel);
  }

  isSending(itemId: number): boolean {
    return this.sending.has(itemId);
  }

  get using(): ModelPick["use"] {
    const thread = this.threadId ? this.deps.reader.thread(this.threadId) : null;
    return (thread && this.useOf(thread)) ?? "default";
  }

  private useOf(thread: ThreadInfo): ModelPick["use"] | null {
    const { brain } = this.deps.config;
    for (const use of ["default", "spare"] as const) if (thread.provider === brain[use]?.provider && thread.model === brain[use].model) return use;
    return null;
  }

  async tick(now = Date.now()): Promise<void> {
    if (!this.deps.identity) void this.titles.tick(now);
    if (this.flushing) return;
    this.flushing = true;
    this.watchdog.tick(now);
    try {
      await this.settleTurns(now);
      this.followLimited(now);
      if (now >= this.retryAt && !this.limited && !this.watchdog.stopping) {
        await this.flush(now);
        await this.rotateIfStale(now);
        await this.switchModelIfBetter(now);
      }
    } catch (error) {
      await this.backOff(error, now);
    } finally {
      this.flushing = false;
    }
  }

  async startFresh(): Promise<void> {
    const old = this.threadId;
    if (!old || !this.deps.reader.thread(old) || this.deps.store.get("brain.wrapping") || this.deps.store.get("brain.needsFresh")) return;
    this.enqueue("event", "none", wrapUp);
    this.deps.store.set("brain.wrapping", old);
  }

  private async backOff(error: unknown, now: number): Promise<void> {
    this.failures += 1;
    this.retryAt = now + Math.min(120_000, 5_000 * 2 ** Math.min(this.failures, 5));
    this.deps.log(`Brain delivery failed: ${errorText(error)}`);
    const waiting = this.deps.store.pendingInbox().find((item) => item.kind === "message" && item.target !== "none");
    if (waiting && this.failures >= 2 && !this.warnedDown) {
      this.warnedDown = true;
      const channel = waiting.target as Place;
      await this.deps.chat
        .send(channel, { text: downNote[channel === "public" ? "public" : "hidden"], replyTo: waiting.reply_to })
        .catch((sendError) => this.deps.log(`Couldn't post that T3 is down: ${errorText(sendError)}`));
    }
  }

  private get limited(): Limited | null {
    return JSON.parse(this.deps.store.get("brain.limited") ?? "null") as Limited | null;
  }

  private set limited(entry: Limited | null) {
    this.deps.store.set("brain.limited", entry ? JSON.stringify(entry) : null);
  }

  private followLimited(now: number): void {
    const entry = this.limited;
    if (!entry) return;
    const next = this.deps.reader.runAfter(entry.runId);
    if (next && !next.continues && this.deps.reader.usageLimit(next.runId)) {
      this.limited = { ...entry, runId: next.runId };
      return;
    }
    if (!next && now < entry.until + resumeGrace) return;
    this.limited = null;
    if (next?.continues) {
      this.stillRetrying(entry.runId, next.runId);
      this.deps.store.addTurn({ run_id: next.runId, thread_id: entry.threadId, target: entry.target, reply_to: entry.replyTo });
      this.answers.sent(next.runId, next.runId, entry.replyTo);
      this.deps.log("Usage is back, following the turn T3 resumed");
    } else this.deps.log("Stopped waiting for usage, sending what's queued");
  }

  private async waitForUsage(turn: Turn, resetsAt: number | null): Promise<void> {
    this.limited = { runId: turn.run_id, threadId: turn.thread_id, target: turn.target, replyTo: turn.reply_to, until: resetsAt ?? Date.now() };
    this.deps.log(`Out of usage${resetsAt ? ` until ${clock(resetsAt)}` : ""}, waiting for T3 to resume the turn`);
    if (turn.target === "none" || this.deps.store.get("brain.limitTold")) return;
    this.deps.store.set("brain.limitTold", "1");
    await this.deps.chat
      .send(turn.target, { text: `out of claude usage${resetsAt ? ` until about ${clock(resetsAt)}` : " for now"}. i'll pick this up by myself when it's back`, replyTo: turn.reply_to })
      .catch((error) => this.deps.log(`Couldn't post the usage note: ${errorText(error)}`));
  }

  private get steered(): Steered[] {
    return JSON.parse(this.deps.store.get("brain.steered") ?? "[]") as Steered[];
  }

  private set steered(entries: Steered[]) {
    this.deps.store.set("brain.steered", entries.length ? JSON.stringify(entries) : null);
  }

  private followSteered(now: number): void {
    const entries = this.steered;
    if (!entries.length) return;
    this.steered = entries.filter((entry) => {
      const run = this.deps.reader.whereSentRunWent(entry.sent);
      if (run && run !== entry.sent && run !== entry.into) {
        if (this.deps.store.turns().some((turn) => turn.run_id === entry.into)) {
          this.deps.store.addTurn({ run_id: entry.into, thread_id: entry.threadId, target: entry.target, reply_to: entry.replyBefore });
        }
        this.stillRetrying(entry.sent, run);
        this.deps.store.addTurn({ run_id: run, thread_id: entry.threadId, target: entry.target, reply_to: entry.replyTo });
        this.answers.sent(run, entry.sent, entry.replyTo);
        this.deps.log("A message missed the turn it was meant to join, following it to its own turn");
        return false;
      }
      if (isBusy(this.deps.reader.runStatus(entry.into))) return true;
      entry.doneAt ??= now;
      return now - entry.doneAt < steerGrace;
    });
  }

  private async settleTurns(now: number): Promise<void> {
    this.followSteered(now);
    this.answers.prune();
    const turns = this.deps.store.turns();
    let typed = false;
    for (const turn of turns) {
      const status = this.deps.reader.runStatus(turn.run_id);
      if (isBusy(status)) {
        if (this.answers.steered(turn.run_id)) await this.postEarly(turn);
        const health = status === "queued" ? "fine" : await this.watchdog.check(turn, now);
        if (health === "unstoppable") await this.tell(turn, `a turn of mine is stuck and t3 won't stop it, so i can't answer until it's gone. force stop ${this.deps.identity ? "my" : "the Assistant"} thread in t3`);
        if (health !== "fine") continue;
        if (!typed && turn.target !== "none" && status !== "queued" && now - this.lastTyping >= typingEvery) {
          this.deps.chat.typing(turn.target);
          this.lastTyping = now;
          typed = true;
        }
        continue;
      }
      if (status === null && now - turn.created_at < 60_000) continue;
      await this.finish(turn, status);
    }
  }

  private async finish(turn: Turn, status: string | null): Promise<void> {
    await this.postEarly(turn);
    const { last } = this.answers.due(turn);
    this.deps.store.endTurn(turn.run_id);
    const cut = this.watchdog.ended(turn.run_id) && status !== "completed";
    const limit = status === "failed" ? this.deps.reader.usageLimit(turn.run_id) : null;
    if (limit) return this.waitForUsage(turn, limit.resetsAt);
    if (status === "completed") {
      this.deps.store.set("brain.limitTold", null);
      const given = this.givenMemory();
      if (given?.run === turn.run_id) {
        this.deps.store.set("brain.memoryAt", String(given.at));
        this.deps.store.set("brain.memoryGiven", null);
      }
    }
    if (cut) await this.recover(turn);
    else if (turn.target !== "none") {
      if (status === "completed" && last) await this.post(turn.target, last);
      else if (status === "failed") await this.tell(turn, failedNote[turn.target === "public" ? "public" : "hidden"]);
    }
    await this.deps.afterTurn(status === "completed").catch((error) => this.deps.log(`After-turn work failed: ${errorText(error)}`));
    const wrapUpWaiting = this.deps.store.pendingInbox().some((item) => item.body === wrapUp || (item.target === "none" && item.source?.type === "retry"));
    if (this.deps.store.get("brain.wrapping") === turn.thread_id && turn.target === "none" && !wrapUpWaiting) {
      this.deps.store.set("brain.wrapping", null);
      this.deps.store.set("brain.needsFresh", "1");
    }
  }

  private get retrying(): string[] {
    return JSON.parse(this.deps.store.get("brain.retrying") ?? "[]") as string[];
  }

  private set retrying(runs: string[]) {
    this.deps.store.set("brain.retrying", runs.length ? JSON.stringify(runs) : null);
  }

  private stillRetrying(from: string, to: string): void {
    if (this.retrying.includes(from)) this.retrying = [...this.retrying, to];
  }

  private async recover(turn: Turn): Promise<void> {
    if (this.retrying.includes(turn.run_id)) {
      this.retrying = [];
      this.deps.store.set("brain.left", "1");
      return this.tell(turn, "that got stuck again right after, so i stopped it and i'm leaving it. tell me if you want another try");
    }
    this.deps.store.enqueue({ kind: "event", target: turn.target, body: cutNote(this.deps.config.brain.stuckMinutes), replyTo: turn.reply_to, source: { type: "retry" } });
    if (turn.target !== "none" && turn.reply_to) await this.tell(turn, "that turn got stuck, so i stopped it and i'm picking it back up");
  }

  private async tell(turn: Turn, text: string): Promise<void> {
    const channel = turn.target === "none" ? this.deps.identity?.place ?? "private" : turn.target;
    await this.deps.chat.send(channel, { text, replyTo: turn.reply_to }).catch((error) => this.deps.log(`Couldn't post about a turn that went wrong: ${errorText(error)}`));
  }

  private async postEarly(turn: Turn): Promise<void> {
    if (turn.target === "none") return;
    for (const answer of this.answers.due(turn).early) {
      this.answers.posting(turn.run_id, answer.id);
      await this.post(turn.target, answer).catch((error) => this.deps.log(`Couldn't post an answer: ${errorText(error)}`));
    }
  }

  private async post(channel: Place, { text: answer, replyTo }: DueAnswer): Promise<void> {
    if (isSilent(answer)) return;
    const media = extractMedia(answer);
    const placed = placeFiles(media.text, media.files, (file) => resolve(this.deps.config.homeDir, file));
    const { text, files } = placed;
    try {
      await this.deps.chat.send(channel, { ...placed, replyTo });
    } catch (error) {
      this.deps.log(`Couldn't post a reply: ${errorText(error)}`);
      if (files.length) await this.deps.chat.send(channel, { text: `${text}\n\n(couldn't attach a file: ${errorText(error)})`, replyTo });
    }
  }

  private stillComing(batch: InboxItem[], now: number): boolean {
    const first = batch[0]!;
    if (now - first.created_at >= (batch.every((item) => item.kind === "talk") ? longestTalkWait : longestWait)) return false;
    if (batch.some((item) => now - item.created_at < debounce[item.kind])) return true;
    const typedAt = first.target === "none" ? undefined : this.ownerTypedAt.get(first.target);
    return typedAt !== undefined && now - typedAt < typingLasts && batch.some((item) => item.kind === "message");
  }

  private async flush(now: number): Promise<void> {
    const pending = this.deps.store.pendingInbox();
    const first = pending[0];
    if (!first) return this.releaseHeld();
    const settled = pending.filter((item) => item.target === first.target);
    if (this.stillComing(settled, now)) return;
    if (this.threadId && this.deps.reader.compacting(this.threadId)) return this.holdForCompact(pending, now);
    this.releaseHeld();

    const threadId = await this.ensureThread();
    const active = this.deps.reader.activeRun(threadId);
    if (this.deps.store.get("brain.needsAccess") === threadId) {
      if (active) return;
      await this.giveAccess(threadId);
    }
    const turns = this.deps.store.turns().filter((turn) => turn.thread_id === threadId);
    const activeTurn = turns.find((turn) => turn.run_id === active);
    if (turns.some((turn) => turn.run_id !== active)) return;
    if (active && activeTurn?.target !== undefined && activeTurn.target !== first.target) return;

    const ids = settled.map((item) => item.id);
    const waiting = this.deps.store.pendingInbox().filter((item) => ids.includes(item.id));
    if (!waiting.length) return;
    const again = this.memoryAgain(threadId);
    const batch = fitting(waiting, longestSend - again.text.length);
    for (const item of batch) this.sending.add(item.id);
    let receipt: SendReceipt;
    try {
      const left = this.deps.store.get("brain.left") ? `${leftNote}\n\n` : "";
      receipt = await this.deps.control.send(threadId, left + again.text + this.compose(batch, first.target));
      this.deps.store.markDelivered(batch.map((item) => item.id));
      if (again.text) this.deps.store.set("brain.memoryGiven", JSON.stringify({ sent: receipt.runId, at: again.at } satisfies GivenMemory));
      this.deps.store.set("brain.left", null);
    } finally {
      this.sending.clear();
    }
    this.failures = 0;
    this.warnedDown = false;
    const replyTo = batch.findLast((item) => item.reply_to)?.reply_to ?? null;

    let runId = receipt.runId;
    if (active && receipt.runId !== active) {
      try {
        await this.deps.control.steer(threadId, receipt.runId, active);
        runId = active;
        const replyBefore = activeTurn?.reply_to ?? null;
        this.steered = [...this.steered, { sent: receipt.runId, into: active, threadId, target: first.target, replyTo: replyTo ?? replyBefore, replyBefore, doneAt: null }];
      } catch (error) {
        this.deps.log(`Steering unavailable, message stays queued: ${errorText(error)}`);
      }
    }
    if (batch.some((item) => item.source?.type === "retry")) this.retrying = [receipt.runId, runId];
    this.deps.store.addTurn({ run_id: runId, thread_id: threadId, target: first.target, reply_to: replyTo ?? activeTurn?.reply_to ?? null });
    this.answers.sent(runId, receipt.runId, replyTo);
  }

  private releaseHeld(): void {
    this.heldSince = null;
    if (this.deps.store.get("brain.compactTold")) this.deps.store.set("brain.compactTold", null);
  }

  private async holdForCompact(pending: InboxItem[], now: number): Promise<void> {
    this.heldSince ??= now;
    if (now - this.heldSince < compactPatience || this.deps.store.get("brain.compactTold")) return;
    this.deps.store.set("brain.compactTold", "1");
    this.deps.log(`${pending.length} waiting for over ${Math.round(compactPatience / 60_000)}m, because T3 is still compacting the thread`);
    const waiting = pending.find((item) => item.kind === "message" && item.target !== "none");
    const channel = waiting ? waiting.target as Place : this.deps.identity?.place ?? "private";
    await this.deps.chat
      .send(channel, { text: compactingNote[channel === "public" ? "public" : "hidden"], replyTo: waiting?.reply_to ?? null })
      .catch((error) => this.deps.log(`Couldn't post about the long compaction: ${errorText(error)}`));
  }

  private givenMemory(): (GivenMemory & { run: string }) | null {
    const given = JSON.parse(this.deps.store.get("brain.memoryGiven") ?? "null") as GivenMemory | null;
    return given && { ...given, run: this.deps.reader.whereSentRunWent(given.sent) ?? given.sent };
  }

  private memoryAgain(threadId: string): { text: string; at: number } {
    const at = this.deps.reader.compactedAt(threadId) ?? 0;
    const known = Math.max(Number(this.deps.store.get("brain.startedAt")), Number(this.deps.store.get("brain.memoryAt")));
    if (at <= known) return { text: "", at };
    const given = this.givenMemory();
    if (given && given.at >= at && isBusy(this.deps.reader.runStatus(given.run))) return { text: "", at };
    try {
      return { text: `${compactedNote}\n\n${this.deps.memory()}\n\n`, at };
    } catch (error) {
      this.deps.log(`Couldn't read memory after a compaction: ${errorText(error)}`);
      return { text: "", at };
    }
  }

  private compose(batch: InboxItem[], target: Target): string {
    const parts = batch.map((item) => [item.body, this.deps.hint?.(item)].filter(Boolean).join("\n"));
    if (batch.length > 1 && batch.every((item) => item.kind === "talk")) parts.push(`(these ${batch.length} came in together. handle them as one conversation, with one public answer per person)`);
    else if (batch.length > 1 && target !== "none") parts.push(`(these ${batch.length} came in together. answer in one final message, and leave out whatever isn't worth posting)`);
    if (target === "public") parts.push("(this is the public channel. your final message gets posted there and everyone can read it)");
    if (target === "secret") parts.push("(this is the secret channel, only they can see it. your final message gets posted there)");
    return parts.join("\n\n");
  }

  private async ensureThread(): Promise<string> {
    const existing = this.threadId;
    const thread = existing ? this.deps.reader.thread(existing) : null;
    if (thread) {
      if (this.deps.store.get("brain.needsFresh")) await this.refresh(thread);
      return thread.threadId;
    }
    const { homeDir, brain } = this.deps.config;
    const find = () => this.deps.reader.projects().find((project) => samePath(project.root, homeDir));
    if (!find()) await this.deps.control.addProject(homeDir, this.deps.identity?.project ?? "Assistant");
    const project = find();
    if (!project) throw new Error(`T3 Code didn't register ${homeDir} as a project.`);
    const pick = await this.deps.pickModel(this.using);
    const choice = brain[pick.use] ?? brain.default;
    const started = await this.deps.control.start({
      project: project.id,
      title: this.deps.identity?.title ?? titleFor(Date.now()),
      message: this.deps.bootstrap(),
      choice,
    });
    this.deps.store.set("brain.thread", started.threadId);
    this.deps.store.set("brain.startedAt", String(Date.now()));
    this.deps.store.set("brain.wrapping", null);
    this.deps.store.set("brain.needsFresh", null);
    this.modelCheckedAt = Date.now();
    this.titles.check();
    this.deps.store.set("brain.needsAccess", started.threadId);
    this.deps.log(`Started brain thread ${started.threadId} on ${choice.model}: ${pick.reason}`);
    const runId = started.runId ?? this.deps.reader.activeRun(started.threadId);
    if (runId) this.deps.store.addTurn({ run_id: runId, thread_id: started.threadId, target: "none", reply_to: null });
    // Newer T3 Code versions refuse this while the first turn runs. Then flush does it once that turn is over.
    await this.giveAccess(started.threadId).catch(() => undefined);
    return started.threadId;
  }

  private async giveAccess(threadId: string): Promise<void> {
    await this.deps.control.setFullAccess(threadId);
    this.deps.store.set("brain.needsAccess", null);
    await this.deps.control.keepOpen(threadId).catch((error) => this.deps.log(`Couldn't turn off auto-settle: ${errorText(error)}`));
  }

  private async refresh(thread: ThreadInfo): Promise<void> {
    const { brain } = this.deps.config;
    const pick = await this.deps.pickModel(this.useOf(thread) ?? "default");
    const choice = brain[pick.use] ?? brain.default;
    const messageId = await this.deps.control.sendFresh(thread.threadId, this.deps.bootstrap(), choice);
    this.deps.store.set("brain.needsFresh", null);
    this.deps.store.set("brain.left", null);
    this.deps.store.set("brain.startedAt", String(Date.now()));
    this.modelCheckedAt = Date.now();
    this.deps.log(`Cleared the brain's context, now on ${choice.model}: ${pick.reason}`);
    for (let attempt = 0; attempt < 40; attempt++) {
      const runId = this.deps.reader.runForMessage(messageId);
      if (runId) {
        this.titles.check();
        return this.deps.store.addTurn({ run_id: runId, thread_id: thread.threadId, target: "none", reply_to: null });
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    throw new Error("T3 Code didn't start the refreshed session.");
  }

  private async switchModelIfBetter(now: number): Promise<void> {
    const threadId = this.threadId;
    if (!this.deps.config.brain.spare || !threadId || now - this.modelCheckedAt < modelCheckEvery) return;
    if (this.deps.store.pendingInbox().length || this.deps.store.turns().length) return;
    this.modelCheckedAt = now;
    const thread = this.deps.reader.thread(threadId);
    const current = thread ? this.useOf(thread) : null;
    if (!thread || !current || thread.state === "working") return;
    const pick = await this.deps.pickModel(current);
    if (pick.use === current || (!pick.urgent && now - Date.parse(thread.updatedAt) < modelSwitchIdle)) return;
    const choice = this.deps.config.brain[pick.use] ?? this.deps.config.brain.default;
    await this.deps.control.setModel(threadId, choice);
    this.deps.log(`Switched the brain to ${choice.model} in the same thread: ${pick.reason}`);
  }

  private async rotateIfStale(now: number): Promise<void> {
    const threadId = this.threadId;
    const startedAt = Number(this.deps.store.get("brain.startedAt") ?? now);
    const { rotateHours, rotateIdleMinutes } = this.deps.config.brain;
    if (!threadId || rotateHours <= 0 || now - startedAt < rotateHours * 3_600_000) return;
    if (this.deps.store.pendingInbox().length || this.deps.store.turns().length) return;
    const thread = this.deps.reader.thread(threadId);
    if (!thread || thread.state === "working" || now - Date.parse(thread.updatedAt) < rotateIdleMinutes * 60_000) return;
    await this.startFresh();
  }
}
