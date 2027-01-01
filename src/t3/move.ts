import type { Store } from "../db.ts";
import { errorText } from "../lib/log.ts";
import { oneLine, truncate, untrusted } from "../lib/text.ts";
import { type T3Control, T3Refusal } from "./control.ts";
import type { Handoff, LinkedEnvironment } from "./linked.ts";
import type { Machines } from "./machines.ts";
import type { T3Reader, ThreadInfo } from "./reader.ts";

export interface MoveDeps {
  store: Store;
  reader: Pick<T3Reader, "thread">;
  linked: Pick<T3Control, "linkedThread" | "move" | "moveChoices">;
  machines: Pick<Machines, "providers">;
}

const machineOf = (handoff: Handoff): string => `${oneLine(handoff.label, 60)} (environmentId ${handoff.environmentId})`;

const problem = (text: string): string => untrusted("t3 code", truncate(text, 600));

const providerHint = async ({ linked, machines }: MoveDeps, old: ThreadInfo, { environmentId, threadId = "" }: Handoff): Promise<string> => {
  const how = `t3_thread_configure with environmentId ${environmentId}, threadId ${threadId} and a modelSelection`;
  const [copy, found] = await Promise.all([linked.linkedThread(environmentId, threadId).catch(() => null), machines.providers(environmentId).catch(() => null)]);
  const { provider, model } = copy?.thread ?? old;
  if (!found) return `couldn't check if its provider ${provider} works there. if messages are refused, change it with ${how}.`;
  const same = found.find((entry) => entry.providerInstanceId === provider);
  if (same?.canRunChildTask) return "";
  const usable = found.filter((entry) => entry.canRunChildTask);
  const list = usable.map((entry) => `${entry.providerInstanceId}${entry.models.some(({ id }) => id === model) ? ` (has ${model})` : ""}`).join("\n");
  return `its provider ${provider} ${same ? "is off or can't run" : "doesn't exist"} there, so change it before you send a message: ${how}.\n${untrusted("providers that work there", list || "none")}`;
};

const describe = async (deps: MoveDeps, thread: ThreadInfo, handoff: Handoff): Promise<string> => {
  if (handoff.state !== "departed" || !handoff.threadId) {
    return `t3 code is still moving it to ${machineOf(handoff)} and finishes that by itself. it hasn't failed. run the same command again in a few minutes to see where it is, with a wake if you need one.`;
  }
  deps.store.moveWatch(thread.threadId, handoff.threadId, handoff);
  const watched = deps.store.watches().some((watch) => watch.thread_id === handoff.threadId);
  return [
    `it's on ${machineOf(handoff)} now. its id there: ${handoff.threadId}`,
    watched ? "your watch went along." : "",
    await providerHint(deps, thread, handoff),
    "nothing runs there until it gets a message.",
  ].filter(Boolean).join("\n");
};

export const moveThread = async (deps: MoveDeps, id: string, to: LinkedEnvironment, project?: string): Promise<string> => {
  const thread = deps.reader.thread(id);
  if (!thread) throw new Error("No open thread with that id here. Only threads on this machine can be moved, and archived ones can't.");
  const before = thread.handoff;
  if (before && before.state !== "failed") {
    const elsewhere = before.environmentId === to.environmentId ? "" : `it was already moved somewhere else, not to ${oneLine(to.label, 60)}.\n`;
    return elsewhere + await describe(deps, thread, before);
  }
  try {
    return await describe(deps, thread, await deps.linked.move(id, to.environmentId, project));
  } catch (error) {
    const now = deps.reader.thread(id)?.handoff;
    if (now && now.state !== "failed") return describe(deps, thread, now);
    if (error instanceof T3Refusal && error.reason === "project_required") {
      const choices = await deps.linked.moveChoices(id, to.environmentId).catch(() => []);
      const list = choices.map((choice) => `${choice.id} · ${oneLine(choice.title, 100)} · ${oneLine(choice.workspaceRoot, 200)}`).join("\n");
      throw new Error(`It needs a project on ${oneLine(to.label, 60)}, give its id with --project.\n${list ? untrusted("projects that fit", list) : `${problem(error.message)}\nt3_project_list with environmentId ${to.environmentId} lists the ones there.`}`);
    }
    if (now && now.handoffId !== before?.handoffId) throw new Error(`The move failed and the thread is still here.\n${problem(now.lastError ?? errorText(error))}`);
    if (error instanceof T3Refusal) throw new Error(`It wasn't moved.\n${problem(error.message)}`);
    throw new Error(`T3 Code hasn't confirmed the move, and the thread is still here for now. Run the same command again in a few minutes before you call it failed.\n${problem(errorText(error))}`);
  }
};
