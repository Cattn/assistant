import { stateOf, type ThreadInfo } from "./reader.ts";

export interface LinkedEnvironment {
  environmentId: string;
  label: string;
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
  };
  runs: { id: string; ordinal: number; status: string }[];
  runtimeRequests: { status: string }[];
  messages: { runId: string | null; role: string; text: string; streaming: boolean; createdAt: string }[];
}

export const toLinkedThread = ({ thread, runs, runtimeRequests, messages }: ThreadSnapshot): LinkedThread | null => {
  if (thread.deletedAt || thread.archivedAt) return null;
  const run = runs.filter((entry) => entry.status !== "cancelled").sort((a, b) => b.ordinal - a.ordinal)[0];
  const override = thread.settledOverride ?? null;
  const settledAt = thread.settledAt ?? null;
  const last = messages.filter((message) => run && message.runId === run.id && message.role === "assistant" && !message.streaming)
    .reduce<ThreadSnapshot["messages"][number] | null>((latest, message) => (latest && Date.parse(latest.createdAt) > Date.parse(message.createdAt) ? latest : message), null);
  return {
    thread: {
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title,
      state: stateOf({ pending: runtimeRequests.some((request) => request.status === "pending"), runStatus: run?.status ?? null }),
      settled: override === "settled" || (override === null && settledAt !== null),
      settledAt,
      snoozed: Boolean(thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()),
      runId: run?.id ?? null,
      runStatus: run?.status ?? null,
      provider: thread.modelSelection?.instanceId ?? null,
      model: thread.modelSelection?.model ?? null,
      runtimeMode: thread.runtimeMode,
      createdBy: thread.createdBy ?? null,
      updatedAt: thread.updatedAt,
      createdAt: thread.createdAt,
      prs: (thread.pullRequests ?? []).flatMap((pr) => (pr.url ? [{ url: pr.url, state: pr.state ?? "unknown" }] : [])),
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
