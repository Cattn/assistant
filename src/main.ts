import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startApi } from "./api.ts";
import { askGuest, type GuestDeps } from "./brain/guest.ts";
import { GuestDesk } from "./brain/guest-desk.ts";
import { ownerReaction, personMessages, speaker, transcript } from "./brain/envelope.ts";
import { Leads } from "./brain/leads.ts";
import { describeUsage, pickModel, type UsageHub } from "./brain/model.ts";
import { OwnerBrain } from "./brain/owner.ts";
import { OwnerMessages } from "./brain/owner-messages.ts";
import { freshHubs, UsageStatus } from "./brain/usage-status.ts";
import { CustomWatchers } from "./brain/watchers.ts";
import { ThreadWatcher } from "./brain/watcher.ts";
import { describeTalks } from "./commands.ts";
import { config, repoRoot } from "./config.ts";
import { DecisionClient } from "./decide/client.ts";
import { GuestScreen } from "./decide/guests.ts";
import { chooseHelperModel, HandoffHints } from "./decide/handoff.ts";
import type { DecisionUse } from "./decide/settings.ts";
import { SpendReporter } from "./decide/spend.ts";
import { leadOf, type Person, type Place, Store, type Talk } from "./db.ts";
import { Gateway } from "./discord/gateway.ts";
import type { PersonArrival } from "./discord/intake.ts";
import { allMachines, registerSlash, thisMachine } from "./discord/slash.ts";
import { activity, isPublicProject } from "./github.ts";
import { errorText, log } from "./lib/log.ts";
import { oneLine, untrusted } from "./lib/text.ts";
import { ago, clock } from "./lib/time.ts";
import { routeCommand } from "./lead-commands.ts";
import { Memory, pruneFolders, scaffoldLeads } from "./memory.ts";
import { T3Control } from "./t3/control.ts";
import { T3Reader } from "./t3/reader.ts";
import { checkSetup } from "./setup.ts";
import { t3Warnings } from "./t3/compat.ts";
import { Machines } from "./t3/machines.ts";
import { MoveBack } from "./t3/move-back.ts";
import { usageHubUrl } from "./t3/settings.ts";
import { everywhere, threadOverview } from "./threads.ts";

const fail = (message: string, retry = false): never => {
  log(message);
  process.exit(retry ? 1 : 2);
};

const token = config.discordToken ?? fail("Missing DISCORD_TOKEN. Copy .env.example to .env and fill it in.");
if (!/^\d{15,22}$/.test(config.ownerId)) fail("OWNER_ID must be your Discord user ID, a long number. In Discord, turn on Developer Mode under Advanced in the settings, then right click your name and pick Copy User ID.");
const setup = await checkSetup(config);
if (setup.missing.length) fail(setup.missing.join("\n"));
for (const warning of setup.warnings) log(warning);

mkdirSync(config.dataDir, { recursive: true });
const lock = new DatabaseSync(join(config.dataDir, "lock.sqlite"));
try {
  lock.exec("BEGIN IMMEDIATE");
} catch {
  fail("Another copy of the assistant is already running.");
}

const startedAt = Date.now();
const store = new Store(join(config.dataDir, "assistant.sqlite"));
const reader = new T3Reader(config.t3Home);
const control = new T3Control(config.t3Home);
let t3Told = "";
const checkT3 = (): void => {
  const warnings = t3Warnings(config.t3Home, reader).join("\n");
  if (warnings && warnings !== t3Told) log(warnings);
  t3Told = warnings;
};
checkT3();
const memory = new Memory(config.homeDir, () => store.watchers().map((watcher) => watcher.command));
const decides = (use: DecisionUse): boolean => config.decisions.uses.includes(use);
const scaffold = async (): Promise<void> => {
  const leads = store.get("channel.assistants") ? "on" : "";
  const values = { owner: config.ownerName, ownerId: config.ownerId, cli: join(repoRoot, "src", "cli.ts"), upload: config.upload ? "on" : "", leads, screen: decides("guests") ? "on" : "", hints: decides("handoff") ? "on" : "" };
  await memory.scaffold(values);
  if (leads) scaffoldLeads(config.leadsDir, values);
};
await scaffold();

const usageHub = async (): Promise<UsageHub | null> => {
  const hubs = await freshHubs(control, log);
  return (config.brain.usageHub ? hubs.find((hub) => hub.id === config.brain.usageHub) : hubs[0]) ?? null;
};
const usageText = async (): Promise<string> => {
  const hub = await usageHub();
  if (!hub) return "no usage hub is set up in t3 code";
  if (!config.brain.spare) return `${describeUsage(hub)}\nthe main thread stays on ${config.brain.default.model}, switching is off`;
  const pick = pickModel(hub, brain.using, config.brain.spareWhenBehind);
  return `${describeUsage(hub)}\nbest pick right now: ${(config.brain[pick.use] ?? config.brain.default).model} (${pick.reason})`;
};

const twoWeeks = 14 * 86_400_000;
const machines = new Machines(control, config.dataDir);
const overview = async (machine: string): Promise<string> => {
  const since = Date.now() - twoWeeks;
  const view = { hide: brain.threadId };
  if (machine === thisMachine) return threadOverview(reader.threads(since), reader.projects(), view);
  if (machine !== allMachines) return everywhere([], [], await machines.read(since, machine), view);
  const linked = await machines.read(since);
  return everywhere(reader.threads(since), reader.projects(), linked, view);
};

const spend = config.spend && config.decisions.project && !config.decisions.apiKey
  ? new SpendReporter({ target: config.spend, project: config.decisions.project, model: config.decisions.model, store, hubUrl: () => usageHubUrl(config.t3Home, config.brain.usageHub), log })
  : null;
const decider = new DecisionClient({ settings: config.decisions, log, ...(spend ? { used: (tokens) => spend.used(tokens) } : {}) });
const hints = decides("handoff") ? new HandoffHints({ decider, store, ownerId: config.ownerId }) : null;

const gateway = new Gateway({
  config,
  store,
  secrets: [token, config.decisions.apiKey ?? "", config.spend?.key ?? ""].filter(Boolean),
  threadTitle: (id) => {
    try {
      return reader.thread(id)?.title ?? null;
    } catch {
      return null;
    }
  },
  log,
  events: {
    owner: (channel, arrivals, missed) => {
      if (leadOf(channel) && !leads.arrived(channel, arrivals)) return;
      const items = ownerMessages.arrived(channel, arrivals, missed);
      if (hints && !missed && !leadOf(channel)) for (const [index, itemId] of items.entries()) void hints.look(itemId, channel, [arrivals[index]!.message]).catch((error) => log(`Couldn't add a hint: ${errorText(error)}`));
    },
    postDeleted: (id) => void leads.deleted(id).catch((error) => log(`Couldn't stop a deleted job: ${errorText(error)}`)),
    ownerEdit: (edit) => {
      if (edit.recent) leads.edited(edit.before.channel);
      ownerMessages.edited(edit);
    },
    ownerReaction: (channel, messageId, emoji) => {
      const lead = leadOf(channel);
      const body = ownerReaction(store, channel, messageId, emoji);
      if (lead) leads.tell(lead, body, "reaction");
      else brain.enqueue("reaction", channel, body);
    },
    ownerTyping: (channel, typing) => (leadOf(channel) ? leads : brain).ownerTyping(channel, typing),
    connected: () => void usageStatus.refresh(true).catch((error) => log(`Couldn't show usage: ${errorText(error)}`)),
    person: (person, talk, arrivals) => personToBrain(person, talk, arrivals),
    guest: (person, messages, images, missed) => guests.queue(person, messages, images, missed),
  },
});

const usageStatus = new UsageStatus({ hub: usageHub, show: (text) => gateway.setStatus(text), log });

const personToBrain = (person: Person, talk: Talk | null, arrivals: PersonArrival[]): void => {
  const channel = talk?.target ?? store.noticeChannel();
  brain.enqueue("talk", channel, personMessages({ store, ownerId: config.ownerId, ownerName: config.ownerName }, { person, talk, channel, arrivals }));
};

const brain = new OwnerBrain({
  config,
  store,
  chat: gateway,
  reader,
  control,
  log,
  pickModel: async (current) => {
    if (!config.brain.spare) return { use: "default", urgent: false, reason: "switching is off" };
    const hub = await usageHub().catch((error) => {
      log(`Couldn't read usage: ${errorText(error)}`);
      return null;
    });
    return pickModel(hub, current, config.brain.spareWhenBehind);
  },
  bootstrap: () => {
    const talks = describeTalks(store);
    const recent = [...store.history("private", 20), ...store.history("secret", 10)].sort((a, b) => a.created_at - b.created_at);
    return [
      "your context was just cleared, so this is a new session. your rules are in AGENTS.md in this folder, read it first if it isn't already loaded.",
      memory.context(),
      recent.length ? `<recent_chat>\n${transcript(recent, (entry) => `${entry.channel} · ${speaker(entry, config.ownerId)}`)}\n</recent_chat>` : "",
      talks ? `people you're talking with in public right now:\n${untrusted("talks", talks)}` : "",
      "nothing to do yet. finish with NO_REPLY, messages will follow.",
    ].filter(Boolean).join("\n\n");
  },
  memory: () => memory.context(),
  ...(hints ? { hint: (item) => hints.for(item) } : {}),
  afterTurn: async () => {
    const issues = memory.lint();
    const summary = issues.join("\n");
    if (summary && summary !== store.get("memory.issues")) brain.enqueue("event", "none", `[housekeeping] these break the memory rules in AGENTS.md, fix them and finish with NO_REPLY:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
    store.set("memory.issues", summary || null);
    await memory.commit();
  },
});

const leads = new Leads({ config, store, chat: gateway, reader, control, shared: () => memory.shared(), log });

const deliver = (target: Place, body: string): void => {
  const lead = leadOf(target);
  if (!lead) brain.enqueue("event", target, body);
  else if (store.lead(lead)) leads.tell(lead, body);
};

const ownerMessages = new OwnerMessages({ store, ownerId: config.ownerId, sending: (itemId) => brain.isSending(itemId) || leads.isSending(itemId) });

const guestDeps: GuestDeps = {
  config,
  ownerId: config.ownerId,
  botId: () => gateway.botId,
  store,
  chat: gateway,
  tellBrain: (channel, body) => brain.enqueue("event", channel, body),
  publicActivity: () => activity([], 7, true),
  projectStatus: async () => {
    const projects = reader.projects();
    const shared = await Promise.all(projects.map(isPublicProject));
    return threadOverview(reader.threads(Date.now() - 3 * 86_400_000), projects.filter((_project, index) => shared[index]), { hide: brain.threadId });
  },
  log,
};

const guestScreen = decides("guests")
  ? new GuestScreen({ decider, store, link: (id) => gateway.link(id), tellOwner: (text) => gateway.send(store.noticeChannel(), { text }, "guest"), log })
  : null;

const guests = new GuestDesk({
  config,
  store,
  chat: gateway,
  ask: ({ person, messages, images, missed, signal }) => askGuest(guestDeps, person, messages.at(-1)!, images, missed, messages, signal),
  toBrain: personToBrain,
  ...(guestScreen ? { screen: (person, messages) => guestScreen.check(person, messages) } : {}),
  log,
});

const watcher = new ThreadWatcher({
  store,
  reader,
  linked: control,
  digestMinutes: config.digestMinutes,
  brainThread: () => brain.threadId,
  isLead: (id) => leads.isLead(id),
  emit: deliver,
});

const watchers = new CustomWatchers({ store, home: config.homeDir, log, emit: (target, body) => brain.enqueue("event", target, body) });

const api = await startApi(config.dataDir, config.apiPort, (input) => routeCommand({ leads, leadsDir: config.leadsDir, tellMain: (target, body) => brain.enqueue("event", target, body), main: {
  config, store, chat: gateway, reader, linked: control, machines, moveBack: new MoveBack(control, config.dataDir), memory,
  brainThread: () => brain.threadId,
  report: (target, body) => brain.enqueue("event", target, body),
  usage: usageText,
  watchers,
  takeOver: (userId) => guests.takeOver(userId),
  ...(decides("handoff") ? { chooseModel: (brief: string) => chooseHelperModel(decider, brief) } : {}),
} }, input)).catch((error) => fail(`Couldn't open the local API on port ${config.apiPort}: ${errorText(error)}`, true));

try {
  await gateway.login(token);
} catch (error) {
  const message = errorText(error);
  if (/disallowed intents/i.test(message)) fail("Discord refused the connection. Turn on Message Content Intent under Bot in the Developer Portal.");
  if (/invalid token/i.test(message)) fail("Discord rejected DISCORD_TOKEN. Reset it in the Developer Portal and update .env.");
  fail(`Couldn't log in to Discord: ${message}`, true);
}
log(`Logged in as ${gateway.client.user!.tag}`);
if (!gateway.client.guilds.cache.size) log(`Not in a server yet. Invite: ${gateway.invite}`);

await registerSlash({
  gateway,
  store,
  ownerId: config.ownerId,
  log,
  threads: overview,
  machines: () => control.links(),
  activity: () => activity(reader.projects(), 3),
  usage: () => control.usageLimits(),
  watchers: (stop) => {
    const names = stop === "all" ? store.watchers().map((watcher) => watcher.name) : stop ? [stop] : [];
    const stopped = names.filter((name) => watchers.remove(name));
    const wakes = store.wakes().filter((wake) => wake.target !== "secret" && !leadOf(wake.target)).map((wake) => `- ${clock(wake.due_at)}${wake.every_ms ? ", repeating" : ""}: ${oneLine(wake.body, 150)}`);
    return [stop ? `stopped: ${stopped.join(", ") || "nothing by that name"}` : "", `**watchers**\n${watchers.describe() || "- none"}`, `**reminders**\n${wakes.join("\n") || "- none"}`].filter(Boolean).join("\n");
  },
  fresh: () => brain.startFresh(),
  leadTags: () => Object.keys(leads.models),
  forumReady: scaffold,
  status: () => {
    const thread = brain.threadId ? reader.thread(brain.threadId) : null;
    return [
      `up since ${ago(startedAt)}`,
      thread ? `session: ${thread.title}, ${thread.state}, ${thread.model ?? "default model"}, ${thread.runtimeMode}` : "session: starts with your next message",
      `waiting to deliver: ${store.pendingInbox().length}`,
      `watching ${store.watches().length} threads, ${store.watchers().length} custom watchers, ${store.wakes().length} reminders`,
      ...(store.get("channel.assistants") ? [`assistants: ${store.leads().filter((lead) => !lead.closed).length} open, forum ${gateway.forumState()}`] : []),
      `talking with: ${store.talks().map((talk) => `${store.person(talk.user_id)!.display_name} until ${clock(talk.ends_at)}`).join(", ") || "nobody"}`,
      `guest model: ${config.guest.model}`,
    ].join("\n");
  },
});

const every = (ms: number, name: string, work: () => void | Promise<void>): NodeJS.Timeout => {
  let last = "";
  return setInterval(async () => {
    try {
      await work();
      last = "";
    } catch (error) {
      const message = errorText(error);
      if (message !== last) log(`${name} failed: ${message}`);
      last = message;
    }
  }, ms);
};

const timers = [
  every(1_000, "Brain", () => (gateway.ready() && gateway.channelId("private") ? brain.tick() : undefined)),
  every(1_000, "Leads", () => (gateway.ready() ? leads.tick() : undefined)),
  every(5_000, "Lead limits", () => leads.enforce()),
  every(5_000, "Thread watcher", () => watcher.tick()),
  every(30_000, "Linked threads", () => watcher.checkLinked()),
  every(1_000, "Custom watchers", () => watchers.tick()),
  every(5_000, "Wakes", () => {
    for (const wake of store.takeDueWakes()) deliver(wake.target, `[wake ${wake.id}${Date.now() - wake.due_at > 5 * 60_000 ? `, late: it was due ${clock(wake.due_at)} but you were offline. skip it if it no longer matters` : ""}] you set this: ${wake.body}`);
  }),
  every(60_000, "T3 check", checkT3),
  every(60_000, "Usage status", () => usageStatus.tick()),
  ...(spend ? [every(60_000, "Decision spend", () => spend.tick())] : []),
  every(6 * 3_600_000, "Cleanup", () => {
    memory.prune();
    pruneFolders(config.leadsDir);
  }),
];

const shutdown = async (): Promise<void> => {
  for (const timer of timers) clearInterval(timer);
  watchers.stopAll();
  api.close();
  await gateway.client.destroy();
  store.close();
  lock.close();
  process.exit(0);
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
process.on("unhandledRejection", (error) => log(`Unhandled rejection: ${errorText(error)}`));
