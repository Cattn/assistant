import { createHash } from "node:crypto";
import { lastWork, threadRun, type ThreadInfo } from "./reader.ts";

export interface LinkedEnvironment {
  environmentId: string;
  label: string;
}

export interface Handoff {
  state: "pending" | "departing" | "departed" | "failed";
  handoffId: string;
  environmentId: string;
  label: string;
  threadId?: string;
  lastError?: string;
}

export const arrivedId = (environmentId: string, threadId: string, { state, handoffId, threadId: newId }: Handoff): string | null => {
  const expected = `thread:import:${createHash("sha256").update(`${environmentId}\n${threadId}\n${handoffId}`).digest("hex").slice(0, 32)}`;
  return state === "departed" && newId === expected ? newId : null;
};

export interface MoveChoice {
  id: string;
  title: string;
  workspaceRoot: string;
}

export interface LinkedThread {
  thread: ThreadInfo;
  finalText: string;
}

export interface ThreadSnapshot {
  thread: {
    id: string;
    projectId: string;
    title: string;
    runtimeMode: string;
    createdBy?: string | null;
    modelSelection?: { instanceId: string; model: string } | null;
    pullRequests?: { url?: string; state?: string }[];
    createdAt: string;
    updatedAt: string;
    archivedAt?: string | null;
    deletedAt?: string | null;
    settledOverride?: string | null;
    settledAt?: string | null;
    snoozedUntil?: string | null;
    handoff?: Handoff | null;
  };
  runs: { id: string; ordinal: number; status: string; completedAt?: string | null; queueHeld?: boolean }[];
  runtimeRequests: { status: string }[];
  messages: { runId: string | null; role: string; text: string; streaming: boolean; createdAt: string }[];
}

export const toLinkedThread = ({ thread, runs, runtimeRequests, messages }: ThreadSnapshot): LinkedThread | null => {
  if (thread.deletedAt || thread.archivedAt) return null;
  const latest = runs.filter((entry) => entry.status !== "cancelled").sort((a, b) => b.ordinal - a.ordinal);
  const run = latest.find((entry) => entry.status !== "queued");
  const queued = latest.find((entry) => entry.status === "queued" && !entry.queueHeld);
  const pending = runtimeRequests.some((request) => request.status === "pending");
  const isCompact = (id: string | null): boolean => id !== null && messages.some((message) => message.runId === id && message.role === "user" && message.text.trim().toLowerCase() === "/compact");
  const current = threadRun(run?.id ?? null, run?.status ?? null, run?.completedAt ?? null, queued?.id ?? null, pending);
  const worked = latest.find((entry) => entry.status !== "queued" && !isCompact(entry.id));
  const beforeCompact = isCompact(current.runId) ? lastWork(worked?.id ?? null, worked?.status ?? null, pending) : undefined;
  const shownRun = (beforeCompact ?? current).runId;
  const override = thread.settledOverride ?? null;
  const settledAt = thread.settledAt ?? null;
  const last = messages.filter((message) => shownRun && message.runId === shownRun && message.role === "assistant" && !message.streaming)
    .reduce<ThreadSnapshot["messages"][number] | null>((latest, message) => (latest && Date.parse(latest.createdAt) > Date.parse(message.createdAt) ? latest : message), null);
  return {
    thread: {
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title,
      ...current,
      ...(beforeCompact ? { beforeCompact } : {}),
      settled: override === "settled" || (override === null && settledAt !== null),
      settledAt,
      snoozed: Boolean(thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()),
      provider: thread.modelSelection?.instanceId ?? null,
      model: thread.modelSelection?.model ?? null,
      runtimeMode: thread.runtimeMode,
      createdBy: thread.createdBy ?? null,
      updatedAt: thread.updatedAt,
      createdAt: thread.createdAt,
      prs: (thread.pullRequests ?? []).flatMap((pr) => (pr.url ? [{ url: pr.url, state: pr.state ?? "unknown" }] : [])),
      ...(thread.handoff ? { handoff: thread.handoff } : {}),
    },
    finalText: last?.text ?? "",
  };
};

export const findEnvironment = (links: LinkedEnvironment[], wanted: string): LinkedEnvironment => {
  const plain = (text: string): string => text.trim().toLowerCase().replaceAll("’", "'");
  const found = links.filter((link) => link.environmentId === wanted.trim() || plain(link.label) === plain(wanted));
  if (found.length === 1) return found[0]!;
  const list = (found.length ? found : links).map((link) => `${link.label} (${link.environmentId})`).join(", ");
  throw new Error(found.length ? `More than one linked machine is called that. Use the id: ${list}` : `No linked machine called "${wanted}". Linked: ${list || "none"}`);
};
