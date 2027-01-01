import type { Store } from "../db.ts";
import { errorText } from "../lib/log.ts";
import { oneLine, truncate, untrusted } from "../lib/text.ts";
import { type T3Control, T3Refusal } from "./control.ts";
import { arrivedId, type Handoff, type LinkedEnvironment, type MoveChoice } from "./linked.ts";
import type { MachineProvider, Machines } from "./machines.ts";
import { type MoveBack, NotStarted } from "./move-back.ts";
import type { T3Reader, ThreadInfo } from "./reader.ts";

export interface MoveDeps {
  store: Store;
  reader: Pick<T3Reader, "thread" | "projects">;
  linked: Pick<T3Control, "linkedThread" | "move" | "moveChoices" | "adopt" | "environmentId">;
  machines: Pick<Machines, "providers">;
  moveBack: Pick<MoveBack, "move">;
}

interface Route {
  read: () => Promise<ThreadInfo | null>;
  start: () => Promise<Handoff>;
  choices: () => Promise<MoveChoice[]>;
  arrived: (old: ThreadInfo, handoff: Handoff) => Promise<string>;
  advice?: (message: string) => string;
  toId: string;
  target: string;
  stays: string;
  allProjects: string;
}

const machineOf = (handoff: Handoff): string => `${oneLine(handoff.label, 60)} (environmentId ${handoff.environmentId})`;

const problem = (text: string): string => untrusted("t3 code", truncate(text, 600));

const providerHint = ({ provider, model }: ThreadInfo, found: MachineProvider[] | null, where: string, thread: string): string => {
  const how = `t3_thread_configure with ${thread} and a modelSelection`;
  if (!found) return `couldn't check if its provider ${provider} works ${where}. if messages are refused, change it with ${how}.`;
  const same = found.find((entry) => entry.providerInstanceId === provider);
  if (same?.canRunChildTask) return "";
  const usable = found.filter((entry) => entry.canRunChildTask);
  const list = usable.map((entry) => `${entry.providerInstanceId}${entry.models.some(({ id }) => id === model) ? ` (has ${model})` : ""}`).join("\n");
  return `its provider ${provider} ${same ? "is off or can't run" : "doesn't exist"} ${where}, so change it before you send a message: ${how}.\n${untrusted(`providers that work ${where}`, list || "none")}`;
};

const run = async (route: Route, old: ThreadInfo): Promise<string> => {
  const tell = async (handoff: Handoff): Promise<string> => {
    const elsewhere = handoff.environmentId !== route.toId;
    const text = handoff.state === "departed" && handoff.threadId
      ? await route.arrived(old, handoff)
      : `t3 code is still moving it to ${elsewhere ? "another machine" : route.target} and finishes that by itself. it hasn't failed. run the same command again in a few minutes to see where it is, with a wake if you need one.`;
    return elsewhere ? `it was already moved somewhere else, not to ${route.target}.\n${text}` : text;
  };
  const why = (text: string): string => [problem(text), route.advice?.(text) ?? ""].filter(Boolean).join("\n");
  const before = old.handoff;
  if (before && before.state !== "failed") return tell(before);
  try {
    return await tell(await route.start());
  } catch (error) {
    if (error instanceof NotStarted) throw error;
    const now = (await route.read().catch(() => null))?.handoff;
    if (now && now.state !== "failed") return tell(now);
    if (error instanceof T3Refusal && error.reason === "project_required") {
      const choices = await route.choices().catch(() => []);
      const list = choices.map((choice) => `${choice.id} · ${oneLine(choice.title, 100)} · ${oneLine(choice.workspaceRoot, 200)}`).join("\n");
      throw new Error(`It needs a project on ${route.target}, give its id with --project.\n${list ? untrusted("projects there", list) : `${problem(error.message)}\n${route.allProjects}`}`);
    }
    if (now && now.handoffId !== before?.handoffId) throw new Error(`The move failed and the thread is still ${route.stays}.\n${why(now.lastError ?? errorText(error))}`);
    if (error instanceof T3Refusal) throw new Error(`It wasn't moved.\n${why(error.message)}`);
    throw new Error(`T3 Code hasn't confirmed the move, and the thread is still ${route.stays} as far as it can be seen from here. Run the same command again in a few minutes before you call it failed.\n${problem(errorText(error))}`);
  }
};

const nextStep = (copy: ThreadInfo | null | undefined, where: string): string => {
  if (!copy) return `t3 code lets it continue ${where} by itself if its provider works. look at it before you send a message.`;
  return copy.state === "idle" ? `nothing runs ${where} until it gets a message.` : `t3 code told it to continue ${where} by itself, its state now: ${copy.state}. don't send a message just to start it.`;
};

const moved = (deps: MoveDeps, from: string, to: string, on: LinkedEnvironment | null): string => {
  deps.store.moveWatch(from, to, on);
  return deps.store.watches().some((watch) => watch.thread_id === to) ? "your watch went along." : "";
};

export const moveThread = async (deps: MoveDeps, id: string, to: LinkedEnvironment, project?: string): Promise<string> => {
  const { reader, linked, machines } = deps;
  const thread = reader.thread(id);
  if (!thread) throw new Error("No open thread with that id here. Use --from MACHINE for one on a linked machine. Archived ones can't be moved.");
  return run({
    read: async () => reader.thread(id),
    start: () => linked.move(id, to.environmentId, project),
    choices: () => linked.moveChoices(id, to.environmentId),
    arrived: async (old, handoff) => {
      const { environmentId, threadId = "" } = handoff;
      const watched = moved(deps, id, threadId, handoff);
      const [copy, found] = await Promise.all([linked.linkedThread(environmentId, threadId).catch(() => null), machines.providers(environmentId).catch(() => null)]);
      return [
        `it's on ${machineOf(handoff)} now. its id there: ${threadId}`,
        watched,
        providerHint(copy?.thread ?? old, found, "there", `environmentId ${environmentId}, threadId ${threadId}`),
        nextStep(copy?.thread, "there"),
      ].filter(Boolean).join("\n");
    },
    toId: to.environmentId,
    target: oneLine(to.label, 60),
    stays: "here",
    allProjects: `t3_project_list with environmentId ${to.environmentId} lists the ones there.`,
  }, thread);
};

export const bringThread = async (deps: MoveDeps, id: string, from: LinkedEnvironment, project?: string): Promise<string> => {
  const { reader, linked, machines, moveBack } = deps;
  const name = oneLine(from.label, 60);
  const read = async (): Promise<ThreadInfo | null> => (await linked.linkedThread(from.environmentId, id))?.thread ?? null;
  const [thread, toId] = await Promise.all([read(), linked.environmentId()]);
  if (!thread) throw new Error(`No open thread with that id on ${name}.`);
  return run({
    read,
    start: () => moveBack.move(id, from, project),
    choices: async () => reader.projects().map(({ id: projectId, title, root }) => ({ id: projectId, title, workspaceRoot: root })),
    arrived: async (old, handoff) => {
      const newId = arrivedId(from.environmentId, id, handoff);
      const here = newId && reader.thread(newId);
      if (!here) throw new Error(`${name} says the thread left, but it isn't open on this machine. Look for it in T3 Code.`);
      const watched = moved(deps, id, newId, null);
      const [adopted, found] = await Promise.all([linked.adopt(newId).then(() => true, () => false), machines.providers(null).catch(() => null)]);
      return [
        `it's on this machine now. its id here: ${newId}`,
        watched,
        adopted ? "" : "t3 code still limits it like work from that machine, because it couldn't be made a normal thread. run the same command again.",
        here.runtimeMode === old.runtimeMode ? "" : `it's in ${here.runtimeMode} mode here, because the link from ${name} doesn't allow more. only they can raise that, in t3 code.`,
        providerHint(here, found, "here", `threadId ${newId}`),
        nextStep(here, "here"),
      ].filter(Boolean).join("\n");
    },
    advice: (message) => {
      if (/over a limited link/.test(message)) return `only the owner can allow that, by making it a normal thread in t3 code on ${name}.`;
      if (!/not linked|link to .* expired|read-only/i.test(message)) return "";
      return `${name} needs its own working link to this machine. the owner makes it in a terminal there: t3 environment link ADDRESS_OF_THIS_MACHINE --pairing-code CODE, with a code from t3 pair here.`;
    },
    toId,
    target: "this machine",
    stays: `on ${name}`,
    allProjects: "t3_project_list lists the ones here.",
  }, thread);
};
