import type { BrainStore, Turn } from "../db.ts";
import type { Answer, T3Reader } from "../t3/reader.ts";

interface Sent {
  run: string;
  replyTo: string | null;
}

interface Entry {
  sent: Sent[];
  posted: string[];
}

export interface DueAnswer {
  id: string;
  text: string;
  replyTo: string | null;
}

export interface AnswersDeps {
  store: BrainStore;
  reader: Pick<T3Reader, "answers" | "messageOf">;
}

export class Answers {
  private readonly deps: AnswersDeps;

  constructor(deps: AnswersDeps) {
    this.deps = deps;
  }

  private get entries(): Record<string, Entry> {
    return JSON.parse(this.deps.store.get("brain.answers") ?? "{}") as Record<string, Entry>;
  }

  private set entries(entries: Record<string, Entry>) {
    this.deps.store.set("brain.answers", Object.keys(entries).length ? JSON.stringify(entries) : null);
  }

  private entry(runId: string): Entry {
    return this.entries[runId] ?? { sent: [], posted: [] };
  }

  sent(runId: string, run: string, replyTo: string | null): void {
    const entry = this.entry(runId);
    this.entries = { ...this.entries, [runId]: { ...entry, sent: [...entry.sent.filter((sent) => sent.run !== run), { run, replyTo }] } };
  }

  steered(runId: string): boolean {
    return this.entry(runId).sent.length > 1;
  }

  posting(runId: string, id: string): void {
    const entry = this.entry(runId);
    this.entries = { ...this.entries, [runId]: { ...entry, posted: [...entry.posted, id] } };
  }

  prune(): void {
    const { entries } = this;
    const open = new Set(this.deps.store.turns().map((turn) => turn.run_id));
    const kept = Object.entries(entries).filter(([runId]) => open.has(runId));
    if (kept.length < Object.keys(entries).length) this.entries = Object.fromEntries(kept);
  }

  due(turn: Turn): { early: DueAnswer[]; last: DueAnswer | null } {
    const entry = this.entry(turn.run_id);
    const messages = entry.sent.map(({ run, replyTo }) => ({ id: this.deps.reader.messageOf(run), replyTo }));
    const heardOf = (answer: Answer) => messages.filter(({ id }) => id !== null && answer.heard.includes(id));
    const early: DueAnswer[] = [];
    let last: DueAnswer | null = null;
    let ours = false;
    let answeredBefore = false;
    for (const answer of this.deps.reader.answers(turn.run_id)) {
      const heard = heardOf(answer);
      ours ||= heard.length > 0;
      const replyTo = heard.findLast((message) => message.replyTo)?.replyTo ?? null;
      const due = !entry.posted.includes(answer.id);
      if (!answer.early) {
        if (due) last = { id: answer.id, text: answer.text, replyTo: replyTo ?? (answeredBefore && heard.length ? null : turn.reply_to) };
      } else if (due && ours) early.push({ id: answer.id, text: answer.text, replyTo });
      answeredBefore = true;
    }
    return { early, last };
  }
}
