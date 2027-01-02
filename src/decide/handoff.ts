import { type Place, relayAuthor, type Store, type StoredMessage } from "../db.ts";
import { truncate } from "../lib/text.ts";
import type { Decider, Decision, Question } from "./client.ts";

export const sure = { quick: 0.7, handoff: 0.7, pass: 0.6 };
const maxMessage = 3_000;
const maxBrief = 6_000;

export type HelperModel = "sonnet" | "opus";

const noul = (instructions: string, yes: string, no: string): Question => ({
  type: "noul",
  instructions,
  criteria: { true_description: yes, false_description: no },
});

export const modelQuestions: Record<string, Question> = {
  task_kind: {
    type: "choice",
    instructions: "An assistant is handing this job brief to a helper agent. Which category best fits the core work?",
    criteria: {
      execute_spec: "Following an explicit written plan, skill, setup recipe, cleanup list, PR metadata fix, or step-by-step script.",
      lookup_summary: "Reading specified docs, URLs, files, or web sources to extract concrete facts, answer bounded questions, or compare options.",
      small_fix: "A small, well-defined UI tweak, narrow feature, or media render from an existing spec where the solution is already clear.",
      hard_bug_perf: "Investigating an unclear, intermittent, or subtle bug, regression, timing mismatch, or deep performance optimization.",
      design_build: "Architectural or visual/UX design, greenfield system, major framework upgrade, or complex multi-part feature with open choices.",
      security_audit: "Security, malware, privacy, trust-boundary, forensic audit, or high-stakes safety, concurrency, or CI review or change.",
      open_research: "Open-ended discovery, reverse engineering, exploit or strategy hunting, signal processing, or inventing something novel without a fixed recipe.",
    },
  },
  difficulty: {
    type: "score",
    instructions: "How much deep reasoning, invention, or high-stakes judgment does this helper brief require?",
    criteria: [
      "Routine: explicit steps, doc lookup, install or export script, or PR metadata",
      "Straightforward: implementing a written plan, small defined fix, bounded web comparison, or standard checklist review",
      "Moderate: several interacting pieces or some open judgment calls",
      "Hard: unclear bug diagnosis, architecture or visual design, performance tuning, security or trust boundaries, or complex cross-system work",
      "Frontier: open-ended discovery or reverse engineering, inventing something novel, or deep security or forensic audit",
    ],
  },
  unclear_bug: noul(
    "Does this job require diagnosing an unclear, subtle, or intermittent bug, regression, timing mismatch, or performance bottleneck?",
    "The root cause is uncertain, intermittent, or requires deep debugging, profiling, or timing or performance investigation.",
    "No bug hunting is needed, or the exact fix and location are already clearly specified.",
  ),
  design_taste: noul(
    "Does this job require architectural design, visual/UX or creative design taste, inventing something new, or making major open design trade-offs?",
    "The helper must design a new system or architecture, do a visual or creative redesign, evaluate open trade-offs, or invent a novel solution.",
    "No design or invention is needed: it implements an existing spec or plan, does a small local tweak, or reports factual lookups.",
  ),
  security_safety: noul(
    "Does this job involve security, malware or supply-chain review, privacy or personal-data scrubbing, auth, permissions, trust boundaries, or high-stakes safety, concurrency, or CI correctness?",
    "Mistakes could cause security, privacy, data-loss, auth, trust-boundary, concurrency, or CI regressions, or the task is a security, forensic, or high-risk unplanned review.",
    "Routine feature, doc lookup, cleanup, or isolated script without security, trust-boundary, or high-stakes safety risk.",
  ),
  open_ended: noul(
    "Is the goal open-ended, vague, or exploratory — such as searching for novel techniques, reverse engineering low-level code, or optimizing as far as possible without a fixed recipe?",
    "There is no fixed recipe or the goal is vague or open-ended; the helper must explore, invent, reverse-engineer, or optimize an open metric.",
    "The task has a concrete, bounded scope and an obvious stopping condition.",
  ),
  large_ambiguous: noul(
    "Does this job involve a major framework upgrade, multiple complex features, or tricky multi-system integration with many edge cases or open judgment calls?",
    "It spans many interacting components or systems, major upgrades, multiple substantial features, or unplanned behavioral changes with tricky edge cases.",
    "It is narrowly scoped, follows a single written plan or checklist, or is a read-only lookup or summary.",
  ),
};

const easyKinds = ["execute_spec", "lookup_summary", "small_fix"] as const;
const riskKeys = ["unclear_bug", "design_taste", "security_safety", "open_ended", "large_ambiguous"] as const;

const trimBrief = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed.length <= maxBrief) return trimmed;
  const head = Math.floor(maxBrief * 0.72);
  const tail = maxBrief - head - 20;
  return `${trimmed.slice(0, head)}\n...[trimmed]...\n${trimmed.slice(-tail)}`;
};

export const modelInput = (brief: string): string => JSON.stringify({ brief: trimBrief(brief) });

export const pickHelperModel = (decision: Decision | null): HelperModel => {
  if (!decision) return "opus";
  const kind = decision.answers.task_kind?.probabilities;
  const difficulty = decision.answers.difficulty?.score;
  if (!kind || typeof difficulty !== "number" || !Number.isFinite(difficulty)) return "opus";
  const easy = easyKinds.reduce((sum, key) => sum + (kind[key] ?? 0), 0);
  const risks = riskKeys.map((key) => decision.answers[key]?.noul);
  if (risks.some((value) => typeof value !== "number" || !Number.isFinite(value))) return "opus";
  const values = risks as number[];
  const sumRisk = values.reduce((sum, value) => sum + value, 0);
  const maxRisk = Math.max(...values);
  return easy >= 0.65 && difficulty <= 2.1 && sumRisk < 1 && maxRisk < 0.6 ? "sonnet" : "opus";
};

export const chooseHelperModel = async (decider: Decider | null, brief: string): Promise<HelperModel> => {
  if (!decider || !brief.trim()) return "opus";
  try {
    return pickHelperModel(await decider.ask(modelInput(brief), modelQuestions));
  } catch {
    return "opus";
  }
};

export const handoffQuestions: Record<string, Question> = {
  work: {
    type: "choice",
    instructions: "An assistant got newest_message from its owner. What does handling the newest message take? Everything else is only context.",
    criteria: {
      chat: "Nothing to do: a greeting, thanks, an opinion, a remark, or an answer that only needs acknowledging.",
      quick: "The assistant does it itself in a few steps: answering or explaining, looking something up, a status check, a small edit, a setting, a note or reminder, or finishing off something a thread already made, like opening its pull request.",
      pass: "Work, feedback, a correction or a new direction for something one of the listed threads is already on, so it should be sent to that thread.",
      fresh: "Real work that no listed thread is on and that takes many steps: building or changing code, finding the cause of a bug, deep research, a long write-up, designing something, or starting a new project.",
    },
  },
};

const attachmentKind = (name: string): string =>
  /\.(png|jpe?g|webp|gif|heic|dng)$/i.test(name) ? "image" : /\.(mp4|mov|webm|mkv)$/i.test(name) ? "video" : /\.(txt|md|pdf|docx?)$/i.test(name) ? "text file" : "file";

const quoted = (message: StoredMessage | undefined, ownerId: string, max: number): { from: string; text: string } | undefined =>
  message && { from: message.author_id === ownerId ? "owner" : message.is_bot && message.author_id !== relayAuthor ? "assistant" : "someone else", text: truncate(message.body, max) };

export const handoffInput = (store: Pick<Store, "history" | "message">, ownerId: string, messages: StoredMessage[]): string => {
  const first = messages[0]!;
  const replyTo = messages.findLast((message) => message.reply_to)?.reply_to;
  const attachments = messages.flatMap((message) => JSON.parse(message.attachments) as string[]).map(attachmentKind);
  return JSON.stringify({
    recent_messages: store.history(first.channel, 1, first.created_at).map((message) => quoted(message, ownerId, 500)),
    replying_to: replyTo ? quoted(store.message(replyTo), ownerId, 600) : undefined,
    attachments: attachments.length ? attachments : undefined,
    newest_message: truncate(messages.map((message) => message.body).join("\n"), maxMessage),
  });
};

const percent = (share: number): string => `${Math.round(share * 100)}% sure`;

export const handoffHint = (decision: Decision): string | null => {
  const work = decision.answers.work!.probabilities ?? {};
  const [quick = 0, pass = 0, fresh = 0] = [work.quick, work.pass, work.fresh];
  const say = (guess: string): string => `(added by code, a guess from a small model, not from them. ignore it if you know better: ${guess})`;
  if (quick >= sure.quick) return say(`this looks quick, so do it yourself. ${percent(quick)}`);
  if (pass + fresh < sure.handoff) return null;
  if (pass >= sure.pass) return say(`this looks like something for a thread that's already on it, so pass it on. ${percent(pass)}`);
  return say(`this looks like a longer job, so hand it to a thread. ${percent(pass + fresh)}`);
};

export class HandoffHints {
  private readonly deps: { decider: Decider; store: Store; ownerId: string };
  private readonly hints = new Map<number, { body: string; hint: string }>();

  constructor(deps: { decider: Decider; store: Store; ownerId: string }) {
    this.deps = deps;
  }

  async look(itemId: number, place: Place, messages: StoredMessage[]): Promise<void> {
    const { decider, store, ownerId } = this.deps;
    const item = store.pendingInbox().find((entry) => entry.id === itemId);
    const text = messages.map((message) => message.body).join("\n");
    if (!item || !text.trim() || messages.some((message) => message.channel !== place)) return;
    const decision = await decider.ask(handoffInput(store, ownerId, messages), handoffQuestions);
    const hint = decision && handoffHint(decision);
    const waiting = new Set(store.pendingInbox().map((entry) => entry.id));
    for (const id of this.hints.keys()) if (!waiting.has(id)) this.hints.delete(id);
    if (hint && waiting.has(itemId)) this.hints.set(itemId, { body: item.body, hint });
  }

  for(item: { id: number; body: string }): string | null {
    const known = this.hints.get(item.id);
    return known?.body === item.body ? known.hint : null;
  }
}
