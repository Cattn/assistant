import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SpentCall } from "./decide/spend.ts";

export type Channel = "private" | "public" | "secret";
export type LeadPlace = `lead:${string}`;
export type Place = Channel | LeadPlace;
export type Target = Place | "none";
export type Tier = "trusted" | "known" | "blocked";
export type InboxKind = "message" | "reaction" | "event" | "talk";
export type Sender = "brain" | "guest" | "lead";

export const leadPlace = (id: string): LeadPlace => `lead:${id}`;
export const leadOf = (place: Target): string | null => (place.startsWith("lead:") ? place.slice(5) : null);

export const relayAuthor = "guest-relay";
export const talkMessages = 100;
const screenedKept = 30 * 86_400_000;

export interface StoredMessage {
  id: string;
  channel: Place;
  author_id: string;
  author_name: string;
  is_bot: number;
  body: string;
  reply_to: string | null;
  attachments: string;
  created_at: number;
  sender: Sender | null;
  post: string | null;
  layout: "parts" | null;
}

export interface Relay {
  note_id: string;
  user_id: string;
  tier: Tier;
  public_id: string;
}

export interface RelayedNote extends Relay {
  author_name: string;
  body: string;
  created_at: number;
}

export interface Person {
  user_id: string;
  username: string;
  display_name: string;
  tier: Tier;
  first_seen: number;
  last_seen: number;
  message_count: number;
}

export interface PersonNote {
  id: number;
  user_id: string;
  body: string;
  source: "owner" | "guest";
  created_at: number;
}

export type InboxSource =
  | { type: "messages"; missed: boolean; arrivals: { id: string; files: string[]; failed: string[] }[] }
  | { type: "edit"; id: string; before: string }
  | { type: "retry" };

export interface InboxItem {
  id: number;
  kind: InboxKind;
  target: Target;
  body: string;
  reply_to: string | null;
  created_at: number;
  source: InboxSource | null;
}

export interface Turn {
  run_id: string;
  thread_id: string;
  target: Target;
  reply_to: string | null;
  created_at: number;
}

export interface Wake {
  id: number;
  body: string;
  due_at: number;
  every_ms: number | null;
  target: Place;
}

export interface Lead {
  id: string;
  title: string;
  model: string;
  agents: number;
  time_ms: number;
  ends_at: number;
  accounts: string;
  limits_at: number;
  closed: number;
  created_at: number;
}

export type BrainStore = Pick<Store, "get" | "set" | "enqueue" | "pendingInbox" | "markDelivered" | "addTurn" | "turns" | "endTurn">;

export interface Screened {
  id: number;
  kind: "blocked" | "flagged";
  user_id: string;
  name: string;
  body: string;
  why: string;
  created_at: number;
}

export interface Talk {
  id: number;
  user_id: string;
  target: Channel;
  why: string;
  started_at: number;
  ends_at: number;
  messages_left: number;
}

export interface Watch {
  thread_id: string;
  note: string;
  last_key: string;
  target: Place;
  environment: string;
  environment_label: string;
}

export interface CustomWatcher {
  name: string;
  command: string;
  every_ms: number | null;
  note: string;
  target: Target;
  repeat: number;
  expires_at: number;
  paused: number;
  failures: number;
  last_output: string;
  next_at: number;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL,
        is_bot INTEGER NOT NULL, body TEXT NOT NULL, reply_to TEXT, attachments TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL, sender TEXT, post TEXT, layout TEXT
      );
      CREATE TABLE IF NOT EXISTS relays (
        note_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tier TEXT NOT NULL, public_id TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel, created_at);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(id UNINDEXED, body);
      CREATE TABLE IF NOT EXISTS people (
        user_id TEXT PRIMARY KEY, username TEXT NOT NULL, display_name TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'known', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS person_names (
        user_id TEXT NOT NULL, name TEXT NOT NULL, first_seen INTEGER NOT NULL, PRIMARY KEY (user_id, name)
      );
      CREATE TABLE IF NOT EXISTS person_notes (
        id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, body TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (bucket TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS usage_bucket ON usage(bucket, at);
      CREATE TABLE IF NOT EXISTS inbox (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, body TEXT NOT NULL,
        reply_to TEXT, created_at INTEGER NOT NULL, delivered_at INTEGER, source TEXT
      );
      CREATE INDEX IF NOT EXISTS inbox_pending ON inbox(id) WHERE delivered_at IS NULL;
      CREATE TABLE IF NOT EXISTS turns (
        run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, target TEXT NOT NULL, reply_to TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wakes (
        id INTEGER PRIMARY KEY, body TEXT NOT NULL, due_at INTEGER NOT NULL, every_ms INTEGER
      );
      CREATE TABLE IF NOT EXISTS talks (
        id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, target TEXT NOT NULL, why TEXT NOT NULL,
        started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, messages_left INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS watchers (
        name TEXT PRIMARY KEY, command TEXT NOT NULL, every_ms INTEGER, note TEXT NOT NULL, target TEXT NOT NULL,
        repeat INTEGER NOT NULL, expires_at INTEGER NOT NULL, paused INTEGER NOT NULL, failures INTEGER NOT NULL,
        last_output TEXT NOT NULL, next_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spent_calls (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, project TEXT NOT NULL, model TEXT NOT NULL, tokens INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS watches (
        thread_id TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', last_key TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL DEFAULT 'private', environment TEXT NOT NULL DEFAULT '', environment_label TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS leads (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL, agents INTEGER NOT NULL, time_ms INTEGER NOT NULL,
        ends_at INTEGER NOT NULL, accounts TEXT NOT NULL, limits_at INTEGER NOT NULL, closed INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kept_from_guest (message_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS screened (
        id INTEGER PRIMARY KEY, kind TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL,
        body TEXT NOT NULL, why TEXT NOT NULL, created_at INTEGER NOT NULL
      );
    `);
    const columns = this.rows<{ name: string }>("PRAGMA table_info(messages)");
    for (const name of ["sender", "post", "layout"]) if (!columns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE messages ADD COLUMN ${name} TEXT`);
    const inboxColumns = this.rows<{ name: string }>("PRAGMA table_info(inbox)");
    if (!inboxColumns.some((column) => column.name === "source")) this.db.exec("ALTER TABLE inbox ADD COLUMN source TEXT");
    for (const table of ["inbox", "turns"]) if (!this.rows<{ name: string }>(`PRAGMA table_info(${table})`).some((column) => column.name === "lane")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN lane TEXT NOT NULL DEFAULT ''`);
    const wakeColumns = this.rows<{ name: string }>("PRAGMA table_info(wakes)");
    if (!wakeColumns.some((column) => column.name === "target")) this.db.exec("ALTER TABLE wakes ADD COLUMN target TEXT NOT NULL DEFAULT 'private'");
    const watchColumns = this.rows<{ name: string }>("PRAGMA table_info(watches)");
    if (!watchColumns.some((column) => column.name === "target")) this.db.exec("ALTER TABLE watches ADD COLUMN target TEXT NOT NULL DEFAULT 'private'");
    for (const name of ["environment", "environment_label"]) if (!watchColumns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE watches ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }

  private rows<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private row<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private run(sql: string, ...params: (string | number | null)[]): number {
    return Number(this.db.prepare(sql).run(...params).lastInsertRowid);
  }

  transaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get(key: string): string | null {
    return this.row<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)?.value ?? null;
  }

  set(key: string, value: string | null): void {
    if (value === null) this.run("DELETE FROM kv WHERE key = ?", key);
    else this.run("INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
  }

  saveMessage(message: StoredMessage): boolean {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO messages (id, channel, author_id, author_name, is_bot, body, reply_to, attachments, created_at, sender, post, layout) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(message.id, message.channel, message.author_id, message.author_name, message.is_bot, message.body, message.reply_to, message.attachments, message.created_at, message.sender, message.post, message.layout);
    if (!result.changes) return false;
    this.run("INSERT INTO messages_fts (id, body) VALUES (?, ?)", message.id, message.body);
    return true;
  }

  editMessage(id: string, body: string): void {
    this.run("UPDATE messages SET body = ? WHERE id = ?", body, id);
    this.run("UPDATE messages_fts SET body = ? WHERE id = ?", body, id);
  }

  forgetMessage(id: string): void {
    this.run("DELETE FROM messages WHERE id = ?", id);
    this.run("DELETE FROM messages_fts WHERE id = ?", id);
  }

  postParts(message: StoredMessage): StoredMessage[] {
    return message.post ? this.rows("SELECT * FROM messages WHERE post = ? ORDER BY length(id), id", message.post) : [message];
  }

  message(id: string): StoredMessage | undefined {
    return this.row("SELECT * FROM messages WHERE id = ?", id);
  }

  lastFromPeople(channel: Place): string | null {
    return this.row<{ id: string }>("SELECT id FROM messages WHERE channel = ? AND is_bot = 0 ORDER BY created_at DESC, id DESC LIMIT 1", channel)?.id ?? null;
  }

  history(channel: Place, limit: number, before = Number.MAX_SAFE_INTEGER): StoredMessage[] {
    return this.rows<StoredMessage>(
      "SELECT * FROM messages WHERE channel = ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT ?",
      channel, before, limit,
    ).reverse();
  }

  saveRelay(relay: Relay): void {
    this.run("INSERT OR IGNORE INTO relays (note_id, user_id, tier, public_id) VALUES (?, ?, ?, ?)", relay.note_id, relay.user_id, relay.tier, relay.public_id);
  }

  relay(noteId: string): Relay | undefined {
    return this.row("SELECT * FROM relays WHERE note_id = ?", noteId);
  }

  notesBefore(message: StoredMessage, windowMs: number, maxLater: number, limit: number): RelayedNote[] {
    return this.rows<RelayedNote>(
      `SELECT relays.*, note.author_name, note.body, note.created_at FROM relays
       JOIN messages note ON note.id = relays.note_id
       JOIN people ON people.user_id = relays.user_id
       WHERE people.tier != 'blocked' AND note.created_at <= ? AND note.created_at > ?
       AND (SELECT count(*) FROM messages later WHERE later.channel = ? AND later.author_id = ? AND later.id != ?
            AND later.created_at > note.created_at AND later.created_at <= ?) < ?
       ORDER BY note.created_at DESC, note.id DESC LIMIT ?`,
      message.created_at, message.created_at - windowMs, message.channel, message.author_id, message.id, message.created_at, maxLater, limit,
    ).reverse();
  }

  lastWithAttachments(channel: Channel, authorId: string, since: number): StoredMessage | undefined {
    return this.row(
      "SELECT * FROM messages WHERE channel = ? AND author_id = ? AND created_at >= ? AND attachments != '[]' ORDER BY created_at DESC, id DESC LIMIT 1",
      channel, authorId, since,
    );
  }

  searchMessages(query: string, authorId: string | null, limit: number): StoredMessage[] {
    const terms = query.match(/[\p{L}\p{N}_]+/gu)?.map((term) => `"${term}"*`).join(" ");
    if (!terms) return [];
    return this.rows(
      `SELECT messages.* FROM messages_fts JOIN messages ON messages.id = messages_fts.id
       WHERE messages_fts MATCH ? AND (? IS NULL OR author_id = ?) ORDER BY created_at DESC LIMIT ?`,
      terms, authorId, authorId, limit,
    );
  }

  seePerson(userId: string, username: string, displayName: string, now = Date.now()): Person {
    this.run(
      `INSERT INTO people (user_id, username, display_name, first_seen, last_seen, message_count) VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name,
       last_seen = excluded.last_seen, message_count = message_count + 1`,
      userId, username, displayName, now, now,
    );
    for (const name of new Set([username, displayName])) this.run("INSERT OR IGNORE INTO person_names VALUES (?, ?, ?)", userId, name, now);
    return this.person(userId)!;
  }

  person(userId: string): Person | undefined {
    return this.row("SELECT * FROM people WHERE user_id = ?", userId);
  }

  findPeople(query: string): Person[] {
    return this.rows(
      `SELECT * FROM people WHERE user_id = ? OR user_id IN (SELECT user_id FROM person_names WHERE name LIKE ?) ORDER BY last_seen DESC LIMIT 10`,
      query, `%${query}%`,
    );
  }

  people(): Person[] {
    return this.rows("SELECT * FROM people ORDER BY tier = 'trusted' DESC, last_seen DESC LIMIT 50");
  }

  personNames(userId: string): string[] {
    return this.rows<{ name: string }>("SELECT name FROM person_names WHERE user_id = ? ORDER BY rowid", userId).map((row) => row.name);
  }

  setTier(userId: string, tier: Tier): void {
    this.run("UPDATE people SET tier = ? WHERE user_id = ?", tier, userId);
    if (tier !== "trusted") this.run("UPDATE talks SET ends_at = min(ends_at, ?), messages_left = 0 WHERE user_id = ?", Date.now(), userId);
  }

  noticeChannel(): Channel {
    return this.get("channel.secret") ? "secret" : "private";
  }

  startTalk(userId: string, target: Channel, why: string, endsAt: number, now = Date.now()): void {
    this.endTalk(userId, now);
    this.run("DELETE FROM talks WHERE ends_at < ?", now - 30 * 86_400_000);
    this.run("INSERT INTO talks (user_id, target, why, started_at, ends_at, messages_left) VALUES (?, ?, ?, ?, ?, ?)", userId, target, why, now, endsAt, talkMessages);
  }

  endTalk(userId: string, now = Date.now()): boolean {
    return this.db.prepare("UPDATE talks SET ends_at = ? WHERE user_id = ? AND ends_at > ?").run(now, userId, now).changes > 0;
  }

  talks(now = Date.now()): Talk[] {
    return this.rows(
      `SELECT talks.* FROM talks JOIN people ON people.user_id = talks.user_id
       WHERE people.tier = 'trusted' AND ends_at > ? AND messages_left > 0 ORDER BY ends_at`,
      now,
    );
  }

  talk(id: number): Talk | undefined {
    return this.row("SELECT * FROM talks WHERE id = ?", id);
  }

  talkFor(userId: string, sentAt: number, now = Date.now()): Talk | undefined {
    return this.row(
      `SELECT talks.* FROM talks JOIN people ON people.user_id = talks.user_id
       WHERE talks.user_id = ? AND people.tier = 'trusted' AND messages_left > 0 AND ends_at > ? AND (started_at <= ? OR ends_at > ?)
       ORDER BY talks.id DESC LIMIT 1`,
      userId, Math.min(sentAt, now), sentAt, now,
    );
  }

  useTalk(id: number, count = 1, now = Date.now()): void {
    this.run("UPDATE talks SET messages_left = max(0, messages_left - ?) WHERE id = ?", count, id);
    this.run("UPDATE talks SET ends_at = min(ends_at, ?) WHERE id = ? AND messages_left = 0", now, id);
  }

  notes(userId: string): PersonNote[] {
    return this.rows("SELECT * FROM person_notes WHERE user_id = ? ORDER BY id", userId);
  }

  addNote(userId: string, body: string, source: "owner" | "guest", keep = 15): void {
    this.run("INSERT INTO person_notes (user_id, body, source, created_at) VALUES (?, ?, ?, ?)", userId, body, source, Date.now());
    this.run(
      `DELETE FROM person_notes WHERE user_id = ? AND source = ? AND id NOT IN
       (SELECT id FROM person_notes WHERE user_id = ? AND source = ? ORDER BY id DESC LIMIT ?)`,
      userId, source, userId, source, keep,
    );
  }

  consume(bucket: string, limit: number, windowMs: number, now = Date.now()): boolean {
    this.run("DELETE FROM usage WHERE bucket = ? AND at <= ?", bucket, now - windowMs);
    const used = this.row<{ n: number }>("SELECT count(*) AS n FROM usage WHERE bucket = ?", bucket)!.n;
    if (used >= limit) return false;
    this.run("INSERT INTO usage VALUES (?, ?)", bucket, now);
    return true;
  }

  fullUntil(bucket: string, limit: number, windowMs: number, now = Date.now()): number | null {
    const at = this.row<{ at: number }>("SELECT at FROM usage WHERE bucket = ? AND at > ? ORDER BY at DESC LIMIT 1 OFFSET ?", bucket, now - windowMs, limit - 1)?.at;
    return at === undefined ? null : at + windowMs;
  }

  lane(place: Place): BrainStore {
    if (!leadOf(place)) return this;
    const key = (name: string): string => name.replace(/^brain\./, `${place}.`);
    return {
      get: (name) => this.get(key(name)),
      set: (name, value) => this.set(key(name), value),
      enqueue: (item) => this.enqueue(item, place),
      pendingInbox: () => this.pendingInbox(place),
      markDelivered: (ids) => this.markDelivered(ids),
      addTurn: (turn) => this.addTurn(turn, place),
      turns: () => this.turns(place),
      endTurn: (runId) => this.endTurn(runId),
    };
  }

  private assertLane(target: Target, lane: string): void {
    if (target !== "none" && (leadOf(target) ? target : "") !== lane) throw new Error("A lead's turns only go to its own post.");
  }

  enqueue(item: { kind: InboxKind; target: Target; body: string; replyTo?: string | null; source?: InboxSource }, lane = ""): number {
    this.assertLane(item.target, lane);
    return this.run(
      "INSERT INTO inbox (kind, target, body, reply_to, created_at, source, lane) VALUES (?, ?, ?, ?, ?, ?, ?)",
      item.kind, item.target, item.body, item.replyTo ?? null, Date.now(), item.source ? JSON.stringify(item.source) : null, lane,
    );
  }

  pendingInbox(lane = ""): InboxItem[] {
    return this.rows<Omit<InboxItem, "source"> & { source: string | null }>("SELECT id, kind, target, body, reply_to, created_at, source FROM inbox WHERE delivered_at IS NULL AND lane = ? ORDER BY id LIMIT 200", lane)
      .map((item) => ({ ...item, source: item.source ? (JSON.parse(item.source) as InboxSource) : null }));
  }

  rewriteInbox(id: number, body: string, replyTo: string, source: InboxSource): void {
    this.run("UPDATE inbox SET body = ?, reply_to = ?, source = ? WHERE id = ?", body, replyTo, JSON.stringify(source), id);
  }

  dropInbox(id: number): void {
    this.run("DELETE FROM inbox WHERE id = ?", id);
  }

  saveScreened(entry: Omit<Screened, "id" | "created_at">, now = Date.now()): number {
    this.run("DELETE FROM screened WHERE created_at < ?", now - screenedKept);
    return this.run("INSERT INTO screened (kind, user_id, name, body, why, created_at) VALUES (?, ?, ?, ?, ?, ?)", entry.kind, entry.user_id, entry.name, entry.body, entry.why, now);
  }

  keepFromGuest(messageIds: string[]): void {
    for (const id of messageIds) this.run("INSERT OR IGNORE INTO kept_from_guest VALUES (?)", id);
  }

  isKeptFromGuest(messageId: string): boolean {
    return this.row("SELECT 1 FROM kept_from_guest WHERE message_id = ?", messageId) !== undefined;
  }

  screened(limit: number): Screened[] {
    return this.rows("SELECT * FROM screened ORDER BY id DESC LIMIT ?", limit);
  }

  screenedEntry(id: number): Screened | undefined {
    return this.row("SELECT * FROM screened WHERE id = ?", id);
  }

  addSpentCall(call: SpentCall): void {
    this.run("INSERT INTO spent_calls (id, at, project, model, tokens) VALUES (?, ?, ?, ?, ?)", call.id, call.at, call.project, call.model, call.tokens);
  }

  spentModels(): string[] {
    return this.rows<{ model: string }>("SELECT DISTINCT model FROM spent_calls ORDER BY model").map((row) => row.model);
  }

  spentCalls(model: string, limit: number): SpentCall[] {
    return this.rows("SELECT id, at, project, model, tokens FROM spent_calls WHERE model = ? ORDER BY at, id LIMIT ?", model, limit);
  }

  dropSpentCalls(ids: string[]): void {
    this.transaction(() => {
      for (const id of ids) this.run("DELETE FROM spent_calls WHERE id = ?", id);
    });
  }

  dropSpentCallsBefore(at: number): void {
    this.run("DELETE FROM spent_calls WHERE at < ?", at);
  }

  markDelivered(ids: number[]): void {
    for (const id of ids) this.run("UPDATE inbox SET delivered_at = ? WHERE id = ?", Date.now(), id);
  }

  addTurn(turn: Omit<Turn, "created_at">, lane = ""): void {
    this.assertLane(turn.target, lane);
    this.run(
      `INSERT INTO turns (run_id, thread_id, target, reply_to, created_at, lane) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET reply_to = excluded.reply_to, target = excluded.target`,
      turn.run_id, turn.thread_id, turn.target, turn.reply_to, Date.now(), lane,
    );
  }

  turns(lane = ""): Turn[] {
    return this.rows("SELECT run_id, thread_id, target, reply_to, created_at FROM turns WHERE lane = ? ORDER BY created_at", lane);
  }

  endTurn(runId: string): void {
    this.run("DELETE FROM turns WHERE run_id = ?", runId);
  }

  addWake(body: string, dueAt: number, everyMs: number | null, target: Place = "private"): number {
    return this.run("INSERT INTO wakes (body, due_at, every_ms, target) VALUES (?, ?, ?, ?)", body, dueAt, everyMs, target);
  }

  wakes(): Wake[] {
    return this.rows("SELECT * FROM wakes ORDER BY due_at");
  }

  removeWake(id: number): boolean {
    return this.db.prepare("DELETE FROM wakes WHERE id = ?").run(id).changes > 0;
  }

  takeDueWakes(now = Date.now()): Wake[] {
    const due = this.rows<Wake>("SELECT * FROM wakes WHERE due_at <= ? ORDER BY due_at", now);
    for (const wake of due) {
      if (wake.every_ms) {
        const missed = Math.floor((now - wake.due_at) / wake.every_ms) + 1;
        this.run("UPDATE wakes SET due_at = ? WHERE id = ?", wake.due_at + missed * wake.every_ms, wake.id);
      } else this.removeWake(wake.id);
    }
    return due;
  }

  watch(threadId: string, note: string, target: Place | null = null, on: { environmentId: string; label: string } | null = null): Place {
    const channel = target ?? this.watches().find((watch) => watch.thread_id === threadId)?.target ?? "private";
    this.run(`INSERT INTO watches (thread_id, note, target, environment, environment_label) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET note = excluded.note, target = excluded.target, environment = excluded.environment, environment_label = excluded.environment_label`,
      threadId, note, channel, on?.environmentId ?? "", on?.label ?? "");
    return channel;
  }

  reportChannel(): Channel {
    return this.watches().some((watch) => watch.target === "secret") ? "secret" : "private";
  }

  saveLead(lead: Lead): void {
    this.run(
      `INSERT OR REPLACE INTO leads (id, title, model, agents, time_ms, ends_at, accounts, limits_at, closed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      lead.id, lead.title, lead.model, lead.agents, lead.time_ms, lead.ends_at, lead.accounts, lead.limits_at, lead.closed, lead.created_at,
    );
  }

  updateLead(id: string, changes: Partial<Omit<Lead, "id">>): void {
    const current = this.lead(id);
    if (current) this.saveLead({ ...current, ...changes });
  }

  lead(id: string): Lead | undefined {
    return this.row("SELECT * FROM leads WHERE id = ?", id);
  }

  leads(): Lead[] {
    return this.rows("SELECT * FROM leads ORDER BY closed, created_at DESC");
  }

  leadByThread(threadId: string): Lead | undefined {
    return this.row("SELECT leads.* FROM kv JOIN leads ON kv.key = 'lead:' || leads.id || '.thread' WHERE kv.value = ?", threadId);
  }

  forgetPlace(place: LeadPlace): void {
    this.run("DELETE FROM watches WHERE target = ?", place);
    this.run("DELETE FROM wakes WHERE target = ?", place);
  }

  unwatch(threadId: string): boolean {
    return this.db.prepare("DELETE FROM watches WHERE thread_id = ?").run(threadId).changes > 0;
  }

  moveWatch(threadId: string, newId: string, on: { environmentId: string; label: string } | null): void {
    this.run("UPDATE OR REPLACE watches SET thread_id = ?, last_key = '', environment = ?, environment_label = ? WHERE thread_id = ?", newId, on?.environmentId ?? "", on?.label ?? "", threadId);
  }

  watches(): Watch[] {
    return this.rows("SELECT * FROM watches");
  }

  setWatchKey(threadId: string, key: string): void {
    this.run("UPDATE watches SET last_key = ? WHERE thread_id = ?", key, threadId);
  }

  watchers(): CustomWatcher[] {
    return this.rows("SELECT * FROM watchers ORDER BY name");
  }

  watcher(name: string): CustomWatcher | undefined {
    return this.row("SELECT * FROM watchers WHERE name = ?", name);
  }

  saveWatcher(watcher: CustomWatcher): void {
    this.run(
      `INSERT OR REPLACE INTO watchers (name, command, every_ms, note, target, repeat, expires_at, paused, failures, last_output, next_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      watcher.name, watcher.command, watcher.every_ms, watcher.note, watcher.target, watcher.repeat, watcher.expires_at,
      watcher.paused, watcher.failures, watcher.last_output, watcher.next_at,
    );
  }

  updateWatcher(name: string, changes: Partial<Omit<CustomWatcher, "name">>): void {
    const current = this.watcher(name);
    if (current) this.saveWatcher({ ...current, ...changes });
  }

  removeWatcher(name: string): boolean {
    return this.db.prepare("DELETE FROM watchers WHERE name = ?").run(name).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
