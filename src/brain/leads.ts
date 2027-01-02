import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { type InboxKind, type Lead, leadOf, leadPlace, type Place, type Store } from "../db.ts";
import type { Chat, Forum } from "../discord/chat.ts";
import type { OwnerArrival } from "../discord/intake.ts";
import { errorText } from "../lib/log.ts";
import { oneLine, untrusted } from "../lib/text.ts";
import { clock } from "../lib/time.ts";
import type { ThreadInfo } from "../t3/reader.ts";
import { speaker, transcript } from "./envelope.ts";
import { type ModelChoice, parseChoice } from "./model.ts";
import { OwnerBrain, type OwnerBrainDeps } from "./owner.ts";

const defaultAgents = 3;
const defaultTime = 8 * 3_600_000;
export const maxAgents = 10;
export const maxTime = 7 * 86_400_000;
const stopAgain = 60_000;

export interface Limits {
  agents?: number;
  timeMs?: number;
  accounts?: string[];
}

export interface Caller {
  lead: Lead;
  self: boolean;
}

export interface LeadsDeps {
  config: Pick<Config, "ownerId" | "leadsDir" | "leadModels" | "brain">;
  store: Store;
  chat: Pick<Chat, "send" | "typing"> & Forum;
  reader: OwnerBrainDeps["reader"] & { startedBy(threadId: string): ThreadInfo[]; origins(threadId: string): string[] };
  control: OwnerBrainDeps["control"];
  shared: () => string;
  log: (message: string) => void;
}

const forumNotes = {
  visible: "other people can see the assistants forum now, so i stopped posting there. running threads keep going. hide it from everyone but you and me, then i'll carry on",
  missing: "i can't see the assistants forum anymore, so nothing gets posted there. running threads keep going. give me access to it again, or make a new one with /setup",
};

const choiceText = ({ provider, model, options }: ModelChoice): string => [provider, model, ...options].join(":");

const accountsOf = (lead: Lead): string[] => lead.accounts.split(",").filter(Boolean);

export const describeLimits = (lead: Lead): string =>
  `${lead.agents} agent${lead.agents === 1 ? "" : "s"} at once, until ${clock(lead.ends_at)}, accounts: ${accountsOf(lead).join(", ") || "any"}`;

export class Leads {
  private readonly deps: LeadsDeps;
  private readonly brains = new Map<string, OwnerBrain>();
  private readonly stopped = new Map<string, number>();
  private adding: Promise<void> | null = null;

  constructor(deps: LeadsDeps) {
    this.deps = deps;
  }

  get models(): Record<string, ModelChoice> {
    const { brain, leadModels } = this.deps.config;
    if (Object.keys(leadModels).length) return leadModels;
    return Object.fromEntries([brain.default, brain.spare].flatMap((choice) => (choice ? [[choice.model.slice(0, 20), choice]] : [])));
  }

  threadOf(lead: Lead): string | null {
    return this.deps.store.get(`${leadPlace(lead.id)}.thread`);
  }

  isLead(threadId: string): boolean {
    return this.deps.store.leadByThread(threadId) !== undefined;
  }

  caller(threadId: string): Caller | null {
    const { store, reader } = this.deps;
    const own = store.leadByThread(threadId);
    if (own) return { lead: own, self: true };
    if (!store.leads().length) return null;
    for (const id of reader.origins(threadId)) {
      const lead = store.leadByThread(id);
      if (lead) return { lead, self: false };
    }
    return null;
  }

  private add(id: string, title: string, model: ModelChoice, limits: Limits, limitsAt: number): void {
    const now = Date.now();
    const time = limits.timeMs ?? defaultTime;
    this.deps.store.saveLead({
      id, title: oneLine(title, 100), model: choiceText(model), agents: limits.agents ?? defaultAgents, time_ms: time, ends_at: now + time,
      accounts: (limits.accounts ?? []).join(","), limits_at: limitsAt, closed: 0, created_at: now,
    });
  }

  private wakeUp(lead: Lead): void {
    this.deps.store.set(`${leadPlace(lead.id)}.closing`, null);
    if (lead.closed) this.deps.store.updateLead(lead.id, { closed: 0, ends_at: Date.now() + lead.time_ms });
  }

  arrived(place: Place, arrivals: OwnerArrival[]): boolean {
    const { store, config } = this.deps;
    const id = leadOf(place)!;
    const lead = store.lead(id);
    if (lead) {
      this.wakeUp(lead);
      return true;
    }
    const first = arrivals.find(({ message }) => message.id === id);
    if (!first?.post || first.message.author_id !== config.ownerId) return false;
    const { title, tags } = first.post;
    const tag = tags.find((name) => Object.hasOwn(this.models, name));
    this.add(id, title, tag ? this.models[tag]! : config.brain.default, {}, 0);
    return true;
  }

  async open(title: string, job: string, modelName: string | null, limits: Limits): Promise<Lead> {
    const { store, chat, config } = this.deps;
    if (modelName !== null && !Object.hasOwn(this.models, modelName)) throw new Error(`No model called "${modelName}". There's ${Object.keys(this.models).join(", ")}.`);
    const id = await chat.openPost(oneLine(title, 100), job, modelName);
    store.transaction(() => {
      this.add(id, title, modelName ? this.models[modelName]! : config.brain.default, limits, Date.now());
      this.tell(id, `[job · from the main assistant, they asked it to start you]\n${job}`, "event");
    });
    return store.lead(id)!;
  }

  tell(id: string, body: string, kind: InboxKind = "event"): void {
    const lead = this.deps.store.lead(id);
    if (!lead) throw new Error("No lead with that id.");
    const place = leadPlace(id);
    this.wakeUp(lead);
    this.deps.store.lane(place).enqueue({ kind, target: place, body });
  }

  edited(place: Place): void {
    const lead = this.deps.store.lead(leadOf(place) ?? "");
    if (lead) this.wakeUp(lead);
  }

  ownerTyping(place: Place, typing: boolean): void {
    const id = leadOf(place);
    if (id) this.brains.get(id)?.ownerTyping(place, typing);
  }

  isSending(itemId: number): boolean {
    return [...this.brains.values()].some((brain) => brain.isSending(itemId));
  }

  setLimits(lead: Lead, limits: Limits, byOwner = false): Lead {
    const { store } = this.deps;
    const now = Date.now();
    const next = {
      agents: limits.agents ?? lead.agents,
      time_ms: limits.timeMs ?? lead.time_ms,
      ends_at: limits.timeMs === undefined ? lead.ends_at : now + limits.timeMs,
      accounts: limits.accounts?.join(",") ?? lead.accounts,
    };
    const had = accountsOf(lead);
    const wants = next.accounts.split(",").filter(Boolean);
    const looser = next.agents > lead.agents || next.ends_at > lead.ends_at || (had.length > 0 && (!wants.length || wants.some((account) => !had.includes(account))));
    if (looser && !byOwner) {
      const last = store.lastFromPeople(leadPlace(lead.id));
      if (!last || store.message(last)!.created_at <= lead.limits_at) throw new Error("Looser limits need a new message from the owner in this post. Ask them.");
    }
    store.updateLead(lead.id, { ...next, ...(looser ? { limits_at: now } : {}) });
    return store.lead(lead.id)!;
  }

  started(lead: Lead): ThreadInfo[] {
    const threadId = this.threadOf(lead);
    return threadId ? this.deps.reader.startedBy(threadId) : [];
  }

  owned(lead: Lead, threadId: string): ThreadInfo {
    const thread = this.started(lead).find((entry) => entry.threadId === threadId && entry.launchedFrom === this.threadOf(lead));
    if (!thread) throw new Error("You didn't start that thread, so you can't message, stop or watch it.");
    return thread;
  }

  assertRoom(lead: Lead, account: string | null, now = Date.now()): void {
    if (now >= lead.ends_at) throw new Error(`Your time ended ${clock(lead.ends_at)}, so no agents can run. Tell the owner where it stands, they can give you more.`);
    const allowed = accountsOf(lead);
    if (allowed.length && (!account || !allowed.includes(account))) throw new Error(`This job may only use these accounts: ${allowed.join(", ")}.`);
    const working = this.started(lead).filter((thread) => thread.state === "working").length;
    if (working >= lead.agents) throw new Error(`${working} of ${lead.agents} agents are working. Wait for one to finish, you'll be woken up.`);
  }

  close(lead: Lead): void {
    const working = this.started(lead).filter((thread) => thread.state === "working");
    if (working.length) throw new Error(`Still working: ${working.map((thread) => oneLine(thread.title, 60)).join(", ")}. Stop them or wait.`);
    this.deps.store.set(`${leadPlace(lead.id)}.closing`, "1");
  }

  private async finishClosing(id: string, completed: boolean): Promise<void> {
    const { store, chat } = this.deps;
    const place = leadPlace(id);
    if (!store.get(`${place}.closing`)) return;
    store.set(`${place}.closing`, null);
    if (!completed || store.lane(place).pendingInbox().length) return;
    store.updateLead(id, { closed: 1 });
    store.forgetPlace(place);
    await chat.closePost(id);
  }

  async deleted(id: string): Promise<void> {
    const { store, control, reader } = this.deps;
    const lead = store.lead(id);
    if (!lead) return;
    const lane = store.lane(leadPlace(id));
    store.updateLead(id, { closed: 1 });
    store.forgetPlace(leadPlace(id));
    lane.markDelivered(lane.pendingInbox().map((item) => item.id));
    const threadId = this.threadOf(lead);
    const run = threadId ? reader.activeRun(threadId) : null;
    const running = [...(threadId && run ? [{ threadId, runId: run }] : []), ...this.started(lead).filter((thread) => thread.state === "working")];
    for (const turn of lane.turns()) lane.endTurn(turn.run_id);
    for (const { threadId: thread, runId } of running) {
      if (runId) await control.interrupt(thread, runId, "The owner deleted this job's post").catch((error) => this.deps.log(`Couldn't stop a deleted job's thread: ${errorText(error)}`));
    }
  }

  private async announce(): Promise<boolean> {
    const { store, chat } = this.deps;
    const state = chat.forumState();
    if (state === "hidden") store.set("leads.told", null);
    else if (store.get("leads.told") !== state) {
      await chat.send("secret", { text: forumNotes[state] });
      store.set("leads.told", state);
    }
    return state === "hidden";
  }

  async tick(now = Date.now()): Promise<void> {
    const { store } = this.deps;
    if (!store.get("channel.assistants") || !(await this.announce())) return;
    await Promise.all(store.leads().map((lead) => {
      const lane = store.lane(leadPlace(lead.id));
      if (!lead.closed || lane.pendingInbox().length || lane.turns().length) return this.brain(lead).tick(now);
    }));
  }

  async enforce(now = Date.now()): Promise<void> {
    for (const lead of this.deps.store.leads()) if (!lead.closed) await this.enforceOne(lead, now);
  }

  private async enforceOne(lead: Lead, now: number): Promise<void> {
    const { store, control, log } = this.deps;
    const place = leadPlace(lead.id);
    const started = this.started(lead);
    const known = JSON.parse(store.get(`${place}.known`) ?? "[]") as string[];
    const fresh = started.filter((thread) => thread.launchedFrom === this.threadOf(lead) && !known.includes(thread.threadId));
    if (fresh.length) {
      for (const thread of fresh) if (!store.watches().some((watch) => watch.thread_id === thread.threadId)) store.watch(thread.threadId, "", place);
      store.set(`${place}.known`, JSON.stringify([...known, ...fresh.map((thread) => thread.threadId)]));
    }
    const working = started.filter((thread) => thread.state === "working" && thread.runId);
    const allowed = accountsOf(lead);
    const wrong = working.filter((thread) => allowed.length && !allowed.includes(thread.provider ?? ""));
    const over = now >= lead.ends_at ? working : [...wrong, ...working.filter((thread) => !wrong.includes(thread)).slice(lead.agents)];
    const told: string[] = [];
    for (const thread of over) {
      const runId = thread.runId!;
      const before = this.stopped.get(runId);
      if (before !== undefined && now - before < stopAgain) continue;
      this.stopped.set(runId, now);
      try {
        await control.interrupt(thread.threadId, runId, "Stopped by the Discord bot: over this job's limits");
      } catch (error) {
        log(`Couldn't stop a thread that's over its limits: ${errorText(error)}`);
        continue;
      }
      if (before !== undefined) continue;
      if (!thread.beforeCompact) store.setWatchKey(thread.threadId, `${runId}:idle`);
      told.push(`${oneLine(thread.title, 100)} (${thread.threadId})`);
    }
    if (told.length) this.tell(lead.id, [
      `[limit] the bot stopped these, because ${now >= lead.ends_at ? "your time is up" : "they were over your limits"}. your limits: ${describeLimits(lead)}`,
      untrusted("thread titles", told.join("\n")),
      now >= lead.ends_at ? "tell them where the job stands and what's left. only they can give you more time." : "start one again when there's room.",
    ].join("\n"));
  }

  private basics(id: string): string {
    const lead = this.deps.store.lead(id)!;
    const notes = join(this.deps.config.leadsDir, "notes", `${id}.md`);
    return [
      `the job is called "${lead.title}". your limits right now: ${describeLimits(lead)}. your notes go in ${notes}.`,
      this.deps.shared(),
      existsSync(notes) ? `<notes>\n${readFileSync(notes, "utf8").trim()}\n</notes>` : "",
    ].filter(Boolean).join("\n\n");
  }

  private bootstrap(id: string): string {
    const { store, config } = this.deps;
    const recent = store.history(leadPlace(id), 30);
    return [
      "you lead one job. your rules are in AGENTS.md in this folder, read it first if it isn't already loaded.",
      this.basics(id),
      recent.length > 1 ? `<recent_chat>\n${transcript(recent, (entry) => speaker(entry, config.ownerId))}\n</recent_chat>` : "",
      "nothing to do yet. finish with NO_REPLY, the job follows.",
    ].filter(Boolean).join("\n\n");
  }

  private brain(lead: Lead): OwnerBrain {
    const existing = this.brains.get(lead.id);
    if (existing) return existing;
    const { config, store, chat, reader, control, log } = this.deps;
    const place = leadPlace(lead.id);
    const own = (target: Place): void => {
      if (target !== place) throw new Error("A lead only posts in its own post.");
    };
    const brain = new OwnerBrain({
      config: { homeDir: config.leadsDir, brain: { ...config.brain, default: parseChoice(lead.model), spare: null, rotateHours: 0 } },
      identity: { place, project: "Assistant leads", title: lead.title },
      store: store.lane(place),
      reader,
      control: Object.assign(Object.create(control) as typeof control, {
        addProject: (path: string, title: string) => (this.adding ??= control.addProject(path, title).finally(() => (this.adding = null))),
      }),
      chat: {
        send: async (target, message) => {
          own(target);
          return chat.send(target, message, "lead");
        },
        typing: (target) => {
          own(target);
          chat.typing(target);
        },
      },
      pickModel: async () => ({ use: "default", urgent: false, reason: "picked for this job" }),
      bootstrap: () => this.bootstrap(lead.id),
      memory: () => this.basics(lead.id),
      afterTurn: (completed) => this.finishClosing(lead.id, completed),
      log: (line) => log(`Lead ${lead.id}: ${line}`),
    });
    this.brains.set(lead.id, brain);
    return brain;
  }
}
