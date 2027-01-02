import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Handoff } from "./linked.ts";

export type ThreadState = "working" | "needs-you" | "done" | "failed" | "idle";

export interface LastWork {
  runId: string | null;
  runStatus: string | null;
  state: ThreadState;
}

export interface ThreadInfo {
  threadId: string;
  projectId: string;
  machine?: string;
  title: string;
  state: ThreadState;
  settled: boolean;
  settledAt: string | null;
  snoozed: boolean;
  runId: string | null;
  runStatus: string | null;
  provider: string | null;
  model: string | null;
  runtimeMode: string;
  createdBy: string | null;
  updatedAt: string;
  createdAt: string;
  prs: { url: string; state: string }[];
  handoff?: Handoff;
  launchedFrom?: string;
  beforeCompact?: LastWork;
}

export interface Answer {
  id: string;
  text: string;
  heard: string[];
  early: boolean;
}

export interface ThreadGroup {
  id: string;
  name: string;
  icon?: unknown;
}

export interface ProjectInfo {
  id: string;
  title: string;
  root: string;
}

export interface ModelUse {
  provider: string;
  model: string;
  effort: string | null;
  turns: number;
}

export interface T3Use {
  turns: number;
  threads: number;
  projects: number;
  days: number;
  startedByUser: number;
  threadsAtOnce: number;
  projectsAtOnce: number;
  models: ModelUse[];
}

interface UseRow {
  thread_id: string;
  project_id: string;
  status: string;
  requested_at: string;
  completed_at: string | null;
  provider: string | null;
  model: string | null;
  options: string | null;
}

const effortOf = (options: string | null): string | null => {
  const list = JSON.parse(options ?? "[]") as unknown;
  const found = Array.isArray(list) ? (list as { id?: string; value?: unknown }[]).find((option) => /^(reasoningE|e)ffort$/.test(option.id ?? "")) : undefined;
  return typeof found?.value === "string" ? found.value : null;
};

const mostAtOnce = (rows: UseRow[], key: (row: UseRow) => string): number => {
  const changes = rows.flatMap((row) => {
    const end = row.completed_at ? Date.parse(row.completed_at) : busy.has(row.status) ? Number.POSITIVE_INFINITY : Number.NaN;
    const start = Date.parse(row.requested_at);
    return end > start ? [{ at: start, by: 1, key: key(row) }, { at: end, by: -1, key: key(row) }] : [];
  }).sort((a, b) => a.at - b.at || a.by - b.by);
  const open = new Map<string, number>();
  let most = 0;
  for (const change of changes) {
    const count = (open.get(change.key) ?? 0) + change.by;
    if (count > 0) open.set(change.key, count);
    else open.delete(change.key);
    most = Math.max(most, open.size);
  }
  return most;
};

const busy = new Set(["queued", "preparing", "starting", "running", "waiting"]);

interface ThreadRow {
  thread_id: string;
  project_id: string;
  title: string;
  runtime_mode: string;
  created_at: string;
  updated_at: string;
  settled_override: string | null;
  settled_at: string | null;
  snoozed_until: string | null;
  created_by: string | null;
  provider: string | null;
  model: string | null;
  prs: string | null;
  handoff: string | null;
  launched_from: string | null;
  run_id: string | null;
  run_status: string | null;
  completed_at: string | null;
  queued_id: string | null;
  queued_compact: number;
  worked_id: string | null;
  worked_status: string | null;
  pending: number;
}

const isCompactRun = (run: string): string => `coalesce((SELECT lower(trim(json_extract(m.payload_json, '$.text'), char(9, 10, 13, 32))) = '/compact'
  FROM orchestration_v2_projection_messages m WHERE m.message_id = json_extract(${run}.payload_json, '$.userMessageId')), 0)`;

const threadSelect = `
  SELECT t.thread_id, t.project_id, t.title, t.runtime_mode, t.created_at, t.updated_at,
    json_extract(t.payload_json, '$.settledOverride') AS settled_override,
    json_extract(t.payload_json, '$.settledAt') AS settled_at,
    json_extract(t.payload_json, '$.snoozedUntil') AS snoozed_until,
    json_extract(t.payload_json, '$.createdBy') AS created_by,
    json_extract(t.payload_json, '$.modelSelection.instanceId') AS provider,
    json_extract(t.payload_json, '$.modelSelection.model') AS model,
    json_extract(t.payload_json, '$.pullRequests') AS prs,
    json_extract(t.payload_json, '$.handoff') AS handoff,
    json_extract(t.payload_json, '$.launchedFrom.threadId') AS launched_from,
    r.run_id, r.status AS run_status, json_extract(r.payload_json, '$.completedAt') AS completed_at,
    (SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = t.thread_id AND status = 'queued' AND json_extract(payload_json, '$.queueHeld') IS NOT 1
      ORDER BY ordinal DESC LIMIT 1) AS queued_id,
    coalesce((SELECT ${isCompactRun("qc")} FROM orchestration_v2_projection_runs qc
      WHERE qc.thread_id = t.thread_id AND qc.status = 'queued' AND json_extract(qc.payload_json, '$.queueHeld') IS NOT 1
      ORDER BY qc.ordinal DESC LIMIT 1), 0) AS queued_compact,
    w.run_id AS worked_id, w.status AS worked_status,
    EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests q
      WHERE q.thread_id = t.thread_id AND q.status = 'pending') AS pending
  FROM orchestration_v2_projection_threads t
  LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = (
    SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id = t.thread_id AND status NOT IN ('cancelled', 'queued') ORDER BY ordinal DESC LIMIT 1)
  LEFT JOIN orchestration_v2_projection_runs w ON w.run_id = (
    SELECT wr.run_id FROM orchestration_v2_projection_runs wr
    WHERE wr.thread_id = t.thread_id AND wr.status NOT IN ('cancelled', 'queued') AND NOT ${isCompactRun("wr")} ORDER BY wr.ordinal DESC LIMIT 1)`;

export const stateOf = ({ pending, runStatus }: { pending: boolean; runStatus: string | null }): ThreadState => {
  if (pending) return "needs-you";
  if (runStatus && busy.has(runStatus)) return "working";
  if (runStatus === "failed") return "failed";
  if (runStatus === "completed") return "done";
  return "idle";
};

// T3 can leave a queue unheld on a usage limit. Give a normal handover time to start.
export const threadRun = (id: string | null, status: string | null, completedAt: string | null, queuedId: string | null, pending: boolean) => {
  const failed = status === "failed" && (!completedAt || Date.now() - Date.parse(completedAt) >= 10_000);
  const queued = queuedId !== null && !failed && !isBusy(status);
  const runStatus = queued ? "queued" : status;
  return { runId: queued ? queuedId : id, runStatus, state: stateOf({ pending, runStatus }) };
};

export const lastWork = (id: string | null, status: string | null, pending: boolean): LastWork => ({ runId: id, runStatus: status, state: stateOf({ pending, runStatus: status }) });

const toThread = (row: ThreadRow): ThreadInfo => {
  const pending = row.pending !== 0;
  const run = threadRun(row.run_id, row.run_status, row.completed_at, row.queued_id, pending);
  const compact = run.runId !== null && (run.runId === row.queued_id ? row.queued_compact !== 0 : run.runId !== row.worked_id);
  return { ...threadOf(row), ...run, ...(compact ? { beforeCompact: lastWork(row.worked_id, row.worked_status, pending) } : {}) };
};

const threadOf = (row: ThreadRow): Omit<ThreadInfo, "runId" | "runStatus" | "state"> => ({
  threadId: row.thread_id,
  projectId: row.project_id,
  title: row.title,
  settled: row.settled_override === "settled" || (row.settled_override === null && row.settled_at !== null),
  settledAt: row.settled_at,
  snoozed: row.snoozed_until !== null && Date.parse(row.snoozed_until) > Date.now(),
  provider: row.provider,
  model: row.model,
  runtimeMode: row.runtime_mode,
  createdBy: row.created_by,
  updatedAt: row.updated_at,
  createdAt: row.created_at,
  prs: (JSON.parse(row.prs ?? "[]") as { url?: string; state?: string }[]).flatMap((pr) => (pr.url ? [{ url: pr.url, state: pr.state ?? "unknown" }] : [])),
  ...(row.handoff ? { handoff: JSON.parse(row.handoff) as Handoff } : {}),
  ...(row.launched_from ? { launchedFrom: row.launched_from } : {}),
});

interface ItemPayload {
  messageId?: string;
  text?: string;
  phase?: string;
  inputIntent?: string;
  nativeItemRef?: { driver?: string } | null;
}

const steers = new Set(["steer", "promoted_queued_to_steer"]);

const neededColumns: Record<string, string[]> = {
  projection_projects: ["project_id", "title", "workspace_root", "deleted_at", "archived_at"],
  orchestration_v2_projection_threads: ["thread_id", "project_id", "title", "runtime_mode", "created_at", "updated_at", "deleted_at", "archived_at", "payload_json"],
  orchestration_v2_projection_runs: ["run_id", "thread_id", "ordinal", "status", "requested_at", "payload_json"],
  orchestration_v2_projection_runtime_requests: ["thread_id", "status"],
  orchestration_v2_projection_messages: ["message_id", "thread_id", "run_id", "role", "streaming", "created_at", "updated_at", "payload_json"],
  orchestration_v2_projection_turn_items: ["thread_id", "run_id", "ordinal", "type", "status", "updated_at", "payload_json"],
  orchestration_v2_projection_subagents: ["thread_id", "run_id", "child_thread_id", "status", "updated_at"],
};

export class T3Reader {
  readonly file: string;
  private readonly runtimeFile: string;

  constructor(t3Home: string) {
    this.file = join(t3Home, "userdata", "statev2.sqlite");
    this.runtimeFile = join(t3Home, "userdata", "server-runtime.json");
  }

  version(): string | null {
    if (!existsSync(this.runtimeFile)) return null;
    return (JSON.parse(readFileSync(this.runtimeFile, "utf8")) as { serverVersion?: string }).serverVersion ?? null;
  }

  missingColumns(): string[] {
    return this.read((db) => Object.entries(neededColumns).flatMap(([table, columns]) => {
      const found = new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((row) => row.name));
      return found.size ? columns.filter((column) => !found.has(column)).map((column) => `${table}.${column}`) : [table];
    }));
  }

  async isRunning(): Promise<boolean> {
    if (!existsSync(this.runtimeFile)) return false;
    const { origin } = JSON.parse(readFileSync(this.runtimeFile, "utf8")) as { origin: string };
    return fetch(origin, { signal: AbortSignal.timeout(5_000) }).then(() => true, () => false);
  }

  private read<T>(read: (db: DatabaseSync) => T): T {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(this.file, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 2000");
      return read(db);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no such (table|column)/i.test(message)) throw new Error(`T3 Code changed its database layout (${message}). src/t3/reader.ts needs updating.`);
      throw error;
    } finally {
      db?.close();
    }
  }

  use(since: number): T3Use {
    return this.read((db) => {
      const from = new Date(since).toISOString();
      const rows = db.prepare(`SELECT r.thread_id, t.project_id, r.status, r.requested_at, r.completed_at,
          json_extract(r.payload_json, '$.modelSelection.instanceId') AS provider,
          json_extract(r.payload_json, '$.modelSelection.model') AS model,
          json_extract(r.payload_json, '$.modelSelection.options') AS options
        FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
        WHERE r.requested_at >= ? AND r.status <> 'cancelled'
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'`).all(from) as unknown as UseRow[];
      const started = db.prepare(`SELECT count(*) AS count FROM orchestration_v2_projection_threads
        WHERE created_at >= ? AND json_extract(payload_json, '$.createdBy') = 'user'
          AND json_extract(payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'`).get(from);
      const models = Object.values(Object.groupBy(rows.filter((row) => row.provider && row.model), (row) => `${row.provider}\n${row.model}`)).map((group): ModelUse => {
        const efforts = Object.entries(Object.groupBy(group!, (row) => effortOf(row.options) ?? "")).sort((a, b) => b[1]!.length - a[1]!.length);
        return { provider: group![0]!.provider!, model: group![0]!.model!, effort: efforts[0]![0] || null, turns: group!.length };
      });
      return {
        turns: rows.length,
        threads: new Set(rows.map((row) => row.thread_id)).size,
        projects: new Set(rows.map((row) => row.project_id)).size,
        days: new Set(rows.map((row) => new Date(row.requested_at).toDateString())).size,
        startedByUser: Number(started?.count ?? 0),
        threadsAtOnce: mostAtOnce(rows, (row) => row.thread_id),
        projectsAtOnce: mostAtOnce(rows, (row) => row.project_id),
        models: models.sort((a, b) => b.turns - a.turns),
      };
    });
  }

  projects(): ProjectInfo[] {
    return this.read((db) =>
      db.prepare("SELECT project_id AS id, title, workspace_root AS root FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL")
        .all().map((row) => ({ ...row }) as unknown as ProjectInfo));
  }

  threads(since: number): ThreadInfo[] {
    return this.read((db) =>
      (db.prepare(`${threadSelect}
        WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.updated_at >= ?
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
          AND json_extract(t.payload_json, '$.handoff.state') IS NOT 'departed'
        ORDER BY t.updated_at DESC`).all(new Date(since).toISOString()) as unknown as ThreadRow[]).map(toThread));
  }

  thread(threadId: string): ThreadInfo | null {
    return this.read((db) => {
      const row = db.prepare(`${threadSelect} WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.thread_id = ?`).get(threadId) as unknown as ThreadRow | undefined;
      return row ? toThread(row) : null;
    });
  }

  startedBy(threadId: string): ThreadInfo[] {
    return this.read((db) =>
      (db.prepare(`${threadSelect} WHERE t.deleted_at IS NULL AND t.thread_id <> ?1 AND t.thread_id IN (
        WITH RECURSIVE links(id, origin) AS MATERIALIZED (
          SELECT thread_id, json_extract(payload_json, '$.launchedFrom.threadId') FROM orchestration_v2_projection_threads
            WHERE json_extract(payload_json, '$.launchedFrom.threadId') IS NOT NULL),
        started(id) AS (SELECT ?1 UNION SELECT links.id FROM started JOIN links ON links.origin = started.id)
        SELECT id FROM started) ORDER BY t.created_at`).all(threadId) as unknown as ThreadRow[]).map(toThread));
  }

  origins(threadId: string): string[] {
    return this.read((db) => db.prepare(`WITH RECURSIVE origin(id) AS (
        SELECT ?1 UNION
        SELECT coalesce(json_extract(t.payload_json, '$.launchedFrom.threadId'), json_extract(t.payload_json, '$.lineage.parentThreadId'))
          FROM origin JOIN orchestration_v2_projection_threads t ON t.thread_id = origin.id)
      SELECT id FROM origin WHERE id IS NOT NULL AND id <> ?1`).all(threadId).map((row) => String(row.id)));
  }

  groupOf(threadId: string): { threadId: string; group: ThreadGroup }[] {
    return this.read((db) =>
      db.prepare(`SELECT t.thread_id, json_extract(t.payload_json, '$.group') AS thread_group FROM orchestration_v2_projection_threads t
        WHERE t.deleted_at IS NULL AND json_extract(t.payload_json, '$.group.id') = (
          SELECT json_extract(payload_json, '$.group.id') FROM orchestration_v2_projection_threads WHERE thread_id = ?)
        ORDER BY t.thread_id <> ?`).all(threadId, threadId)
        .map((row) => ({ threadId: String(row.thread_id), group: JSON.parse(String(row.thread_group)) as ThreadGroup })));
  }

  activeRun(threadId: string): string | null {
    return this.read((db) => {
      const row = db.prepare(`SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ?
        AND status IN ('preparing', 'starting', 'running', 'waiting') ORDER BY ordinal DESC LIMIT 1`).get(threadId);
      return (row?.run_id as string | undefined) ?? null;
    });
  }

  compacting(threadId: string): boolean {
    return this.read((db) => db.prepare(`SELECT 1 FROM orchestration_v2_projection_runs r
      WHERE r.thread_id = ? AND ${isCompactRun("r")} AND (r.status IN ('preparing', 'starting', 'running', 'waiting')
        OR (r.status = 'queued' AND json_extract(r.payload_json, '$.queueHeld') IS NOT 1 AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs o
          WHERE o.thread_id = r.thread_id AND o.status IN ('preparing', 'starting', 'running', 'waiting')))) LIMIT 1`).get(threadId) !== undefined);
  }

  compactedAt(threadId: string): number | null {
    return this.read((db) => {
      const row = db.prepare(`SELECT max(coalesce(json_extract(payload_json, '$.completedAt'), updated_at)) AS at FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ? AND type = 'compaction' AND status = 'completed'`).get(threadId);
      const at = Date.parse(String(row?.at));
      return Number.isFinite(at) ? at : null;
    });
  }

  runForMessage(messageId: string): string | null {
    return this.read((db) => (db.prepare("SELECT run_id FROM orchestration_v2_projection_messages WHERE message_id = ?").get(messageId)?.run_id as string | undefined) ?? null);
  }

  whereSentRunWent(runId: string): string | null {
    return this.read((db) => (db.prepare(`SELECT m.run_id FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_messages m ON m.message_id = json_extract(r.payload_json, '$.userMessageId')
      WHERE r.run_id = ?`).get(runId)?.run_id as string | undefined) ?? null);
  }

  runStatus(runId: string): string | null {
    return this.read((db) => (db.prepare("SELECT status FROM orchestration_v2_projection_runs WHERE run_id = ?").get(runId)?.status as string | undefined) ?? null);
  }

  usageLimit(runId: string): { resetsAt: number | null } | null {
    return this.read((db) => {
      const row = db.prepare(`SELECT json_extract(payload_json, '$.failure.resetAt') AS resetAt FROM orchestration_v2_projection_turn_items
        WHERE run_id = ? AND type = 'error' AND json_extract(payload_json, '$.failure.class') = 'usage_limit' ORDER BY updated_at DESC LIMIT 1`).get(runId);
      if (!row) return null;
      const resetsAt = Date.parse(String(row.resetAt));
      return { resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
    });
  }

  activity(runId: string): { at: number; usageBackAt: number | null } {
    return this.read((db) => {
      const row = db.prepare(`WITH RECURSIVE
        run(run_id, thread_id, requested_at) AS (SELECT run_id, thread_id, requested_at FROM orchestration_v2_projection_runs WHERE run_id = ?),
        helpers(thread_id, updated_at) AS (
          SELECT s.child_thread_id, s.updated_at FROM run JOIN orchestration_v2_projection_subagents s ON s.thread_id = run.thread_id
            WHERE s.run_id = run.run_id OR s.status IN ('pending', 'running', 'waiting')
          UNION
          SELECT s.child_thread_id, s.updated_at FROM helpers JOIN orchestration_v2_projection_subagents s ON s.thread_id = helpers.thread_id),
        items(type, updated_at, payload_json) AS (
          SELECT i.type, i.updated_at, i.payload_json FROM run JOIN orchestration_v2_projection_turn_items i ON i.run_id = run.run_id
          UNION ALL
          SELECT type, updated_at, payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id IN (SELECT thread_id FROM helpers))
        SELECT
          (SELECT max(at) FROM (
            SELECT requested_at AS at FROM run
            UNION ALL SELECT max(updated_at) FROM helpers
            UNION ALL SELECT max(updated_at) FROM items WHERE type NOT IN ('user_message', 'notification', 'run_interrupt_request', 'run_interrupt_result')
            UNION ALL SELECT max(m.updated_at) FROM run JOIN orchestration_v2_projection_messages m ON m.run_id = run.run_id AND m.role = 'assistant'
            UNION ALL SELECT max(updated_at) FROM orchestration_v2_projection_messages WHERE role = 'assistant' AND thread_id IN (SELECT thread_id FROM helpers)
          )) AS at,
          (SELECT max(json_extract(payload_json, '$.failure.resetAt')) FROM items WHERE type = 'error' AND json_extract(payload_json, '$.failure.class') = 'usage_limit') AS usageBackAt`).get(runId);
      const at = Date.parse(String(row?.at));
      const usageBackAt = Date.parse(String(row?.usageBackAt));
      return { at: Number.isFinite(at) ? at : 0, usageBackAt: Number.isFinite(usageBackAt) ? usageBackAt : null };
    });
  }

  runAfter(runId: string): { runId: string; continues: boolean } | null {
    return this.read((db) => {
      const row = db.prepare(`SELECT n.run_id, json_extract(n.payload_json, '$.usageLimitContinuationOfRunId') AS continued
        FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_runs n ON n.thread_id = r.thread_id AND n.ordinal > r.ordinal
        WHERE r.run_id = ? AND n.status <> 'cancelled' ORDER BY n.ordinal LIMIT 1`).get(runId);
      return row ? { runId: String(row.run_id), continues: row.continued === runId } : null;
    });
  }

  messageOf(runId: string): string | null {
    return this.read((db) => (db.prepare("SELECT json_extract(payload_json, '$.userMessageId') AS id FROM orchestration_v2_projection_runs WHERE run_id = ?").get(runId)?.id as string | undefined) ?? null);
  }

  answers(runId: string): Answer[] {
    return this.read((db) => {
      const items = db.prepare(`SELECT type, status, CASE WHEN type IN ('user_message', 'assistant_message') THEN payload_json END AS payload
        FROM orchestration_v2_projection_turn_items WHERE run_id = ? ORDER BY ordinal`).all(runId)
        .map((row) => ({ type: row.type, status: row.status, ...(JSON.parse(String(row.payload ?? "{}")) as ItemPayload) }));
      const answers: Answer[] = [];
      let heard: string[] = [];
      items.forEach((item, index) => {
        if (item.type === "user_message" && item.messageId) heard.push(item.messageId);
        const next = items[index + 1];
        const stopped = item.type === "assistant_message" && item.status === "completed" && item.phase === "final_answer" && item.nativeItemRef?.driver === "claudeAgent";
        if (!stopped || !item.messageId || next?.type !== "user_message" || !steers.has(next.inputIntent ?? "")) return;
        answers.push({ id: item.messageId, text: item.text ?? "", heard, early: true });
        heard = [];
      });
      const last = db.prepare(`SELECT message_id, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
        WHERE run_id = ? AND role = 'assistant' AND streaming = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(runId);
      if (last && !answers.some((answer) => answer.id === last.message_id)) answers.push({ id: String(last.message_id), text: String(last.text ?? ""), heard, early: false });
      return answers;
    });
  }

  finalText(runId: string): string {
    return this.read((db) => {
      const row = db.prepare(`SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
        WHERE run_id = ? AND role = 'assistant' AND streaming = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(runId);
      return (row?.text as string | undefined) ?? "";
    });
  }

  searchUserMessages(query: string, limit: number): { threadId: string; title: string; text: string; at: string }[] {
    return this.read((db) =>
      db.prepare(`SELECT m.thread_id AS threadId, t.title, json_extract(m.payload_json, '$.text') AS text, m.created_at AS at
        FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
        WHERE m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'user' AND t.deleted_at IS NULL
          AND instr(lower(json_extract(m.payload_json, '$.text')), lower(?)) > 0
        ORDER BY m.created_at DESC LIMIT ?`).all(query, limit)
        .map((row) => ({ ...row }) as unknown as { threadId: string; title: string; text: string; at: string }));
  }
}

export const isBusy = (status: string | null): boolean => status !== null && busy.has(status);
