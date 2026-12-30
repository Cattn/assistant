import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type ThreadState = "working" | "needs-you" | "done" | "failed" | "idle";

export interface ThreadInfo {
  threadId: string;
  projectId: string;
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
}

export interface ProjectInfo {
  id: string;
  title: string;
  root: string;
}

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
  run_id: string | null;
  run_status: string | null;
  pending: number;
}

const threadSelect = `
  SELECT t.thread_id, t.project_id, t.title, t.runtime_mode, t.created_at, t.updated_at,
    json_extract(t.payload_json, '$.settledOverride') AS settled_override,
    json_extract(t.payload_json, '$.settledAt') AS settled_at,
    json_extract(t.payload_json, '$.snoozedUntil') AS snoozed_until,
    json_extract(t.payload_json, '$.createdBy') AS created_by,
    json_extract(t.payload_json, '$.modelSelection.instanceId') AS provider,
    json_extract(t.payload_json, '$.modelSelection.model') AS model,
    json_extract(t.payload_json, '$.pullRequests') AS prs,
    r.run_id, r.status AS run_status,
    EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests q
      WHERE q.thread_id = t.thread_id AND q.status = 'pending') AS pending
  FROM orchestration_v2_projection_threads t
  LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = (
    SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id = t.thread_id AND status <> 'cancelled' ORDER BY ordinal DESC LIMIT 1)`;

const stateOf = (row: ThreadRow): ThreadState => {
  if (row.pending) return "needs-you";
  if (row.run_status && busy.has(row.run_status)) return "working";
  if (row.run_status === "failed") return "failed";
  if (row.run_status === "completed") return "done";
  return "idle";
};

const toThread = (row: ThreadRow): ThreadInfo => ({
  threadId: row.thread_id,
  projectId: row.project_id,
  title: row.title,
  state: stateOf(row),
  settled: row.settled_override === "settled" || (row.settled_override === null && row.settled_at !== null),
  settledAt: row.settled_at,
  snoozed: row.snoozed_until !== null && Date.parse(row.snoozed_until) > Date.now(),
  runId: row.run_id,
  runStatus: row.run_status,
  provider: row.provider,
  model: row.model,
  runtimeMode: row.runtime_mode,
  createdBy: row.created_by,
  updatedAt: row.updated_at,
  createdAt: row.created_at,
  prs: (JSON.parse(row.prs ?? "[]") as { url?: string; state?: string }[]).flatMap((pr) => (pr.url ? [{ url: pr.url, state: pr.state ?? "unknown" }] : [])),
});

const neededColumns: Record<string, string[]> = {
  projection_projects: ["project_id", "title", "workspace_root", "deleted_at", "archived_at"],
  orchestration_v2_projection_threads: ["thread_id", "project_id", "title", "runtime_mode", "created_at", "updated_at", "deleted_at", "archived_at", "payload_json"],
  orchestration_v2_projection_runs: ["run_id", "thread_id", "ordinal", "status", "requested_at", "payload_json"],
  orchestration_v2_projection_runtime_requests: ["thread_id", "status"],
  orchestration_v2_projection_messages: ["message_id", "thread_id", "run_id", "role", "streaming", "created_at", "updated_at", "payload_json"],
  orchestration_v2_projection_turn_items: ["thread_id", "run_id", "type", "updated_at", "payload_json"],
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
    return this.use((db) => Object.entries(neededColumns).flatMap(([table, columns]) => {
      const found = new Set(db.prepare("SELECT name FROM pragma_table_info(?)").all(table).map((row) => row.name));
      return found.size ? columns.filter((column) => !found.has(column)).map((column) => `${table}.${column}`) : [table];
    }));
  }

  private use<T>(read: (db: DatabaseSync) => T): T {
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

  projects(): ProjectInfo[] {
    return this.use((db) =>
      db.prepare("SELECT project_id AS id, title, workspace_root AS root FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL")
        .all().map((row) => ({ ...row }) as unknown as ProjectInfo));
  }

  threads(since: number): ThreadInfo[] {
    return this.use((db) =>
      (db.prepare(`${threadSelect}
        WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.updated_at >= ?
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
        ORDER BY t.updated_at DESC`).all(new Date(since).toISOString()) as unknown as ThreadRow[]).map(toThread));
  }

  thread(threadId: string): ThreadInfo | null {
    return this.use((db) => {
      const row = db.prepare(`${threadSelect} WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.thread_id = ?`).get(threadId) as unknown as ThreadRow | undefined;
      return row ? toThread(row) : null;
    });
  }

  activeRun(threadId: string): string | null {
    return this.use((db) => {
      const row = db.prepare(`SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ?
        AND status IN ('preparing', 'starting', 'running', 'waiting') ORDER BY ordinal DESC LIMIT 1`).get(threadId);
      return (row?.run_id as string | undefined) ?? null;
    });
  }

  runForMessage(messageId: string): string | null {
    return this.use((db) => (db.prepare("SELECT run_id FROM orchestration_v2_projection_messages WHERE message_id = ?").get(messageId)?.run_id as string | undefined) ?? null);
  }

  whereSentRunWent(runId: string): string | null {
    return this.use((db) => (db.prepare(`SELECT m.run_id FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_messages m ON m.message_id = json_extract(r.payload_json, '$.userMessageId')
      WHERE r.run_id = ?`).get(runId)?.run_id as string | undefined) ?? null);
  }

  runStatus(runId: string): string | null {
    return this.use((db) => (db.prepare("SELECT status FROM orchestration_v2_projection_runs WHERE run_id = ?").get(runId)?.status as string | undefined) ?? null);
  }

  usageLimit(runId: string): { resetsAt: number | null } | null {
    return this.use((db) => {
      const row = db.prepare(`SELECT json_extract(payload_json, '$.failure.resetAt') AS resetAt FROM orchestration_v2_projection_turn_items
        WHERE run_id = ? AND type = 'error' AND json_extract(payload_json, '$.failure.class') = 'usage_limit' ORDER BY updated_at DESC LIMIT 1`).get(runId);
      if (!row) return null;
      const resetsAt = Date.parse(String(row.resetAt));
      return { resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
    });
  }

  activity(runId: string): { at: number; usageBackAt: number | null } {
    return this.use((db) => {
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
    return this.use((db) => {
      const row = db.prepare(`SELECT n.run_id, json_extract(n.payload_json, '$.usageLimitContinuationOfRunId') AS continued
        FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_runs n ON n.thread_id = r.thread_id AND n.ordinal > r.ordinal
        WHERE r.run_id = ? AND n.status <> 'cancelled' ORDER BY n.ordinal LIMIT 1`).get(runId);
      return row ? { runId: String(row.run_id), continues: row.continued === runId } : null;
    });
  }

  finalText(runId: string): string {
    return this.use((db) => {
      const row = db.prepare(`SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
        WHERE run_id = ? AND role = 'assistant' AND streaming = 0 ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(runId);
      return (row?.text as string | undefined) ?? "";
    });
  }

  searchUserMessages(query: string, limit: number): { threadId: string; title: string; text: string; at: string }[] {
    return this.use((db) =>
      db.prepare(`SELECT m.thread_id AS threadId, t.title, json_extract(m.payload_json, '$.text') AS text, m.created_at AS at
        FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
        WHERE m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'user' AND t.deleted_at IS NULL
          AND instr(lower(json_extract(m.payload_json, '$.text')), lower(?)) > 0
        ORDER BY m.created_at DESC LIMIT ?`).all(query, limit)
        .map((row) => ({ ...row }) as unknown as { threadId: string; title: string; text: string; at: string }));
  }
}

export const isBusy = (status: string | null): boolean => status !== null && busy.has(status);
