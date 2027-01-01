import type { BrainStore } from "../db.ts";
import { errorText } from "../lib/log.ts";
import { localDate } from "../lib/time.ts";
import type { T3Control } from "../t3/control.ts";
import type { T3Reader } from "../t3/reader.ts";

const automatic = /^Assistant( \d{4}-\d{2}-\d{2})?$/;
const retryAfter = 10 * 60_000;
const maxTries = 3;
const maxFailures = 3;

export const titleFor = (time: number): string => `Assistant ${localDate(time)}`;

export interface BrainTitlesDeps {
  store: BrainStore;
  reader: Pick<T3Reader, "thread" | "groupOf">;
  control: Pick<T3Control, "rename" | "renameGroup">;
  log: (message: string) => void;
}

export class BrainTitles {
  private readonly deps: BrainTitlesDeps;
  private triesLeft = maxTries;
  private nextTry = 0;
  private working = false;
  private logged = false;

  constructor(deps: BrainTitlesDeps) {
    this.deps = deps;
  }

  check(): void {
    this.triesLeft = maxTries;
    this.nextTry = 0;
    this.logged = false;
  }

  async tick(now: number): Promise<void> {
    if (this.working || !this.triesLeft || now < this.nextTry) return;
    this.working = true;
    const tries = --this.triesLeft;
    this.nextTry = now + retryAfter;
    try {
      const failure = await this.update();
      if (failure === null) {
        if (this.triesLeft === tries) this.triesLeft = 0;
      } else this.report(failure);
    } catch (error) {
      this.report(errorText(error));
    } finally {
      this.working = false;
    }
  }

  private report(failure: string): void {
    if (!this.logged) this.deps.log(`Couldn't update the date in the thread's name: ${failure}`);
    this.logged = true;
  }

  private async update(): Promise<string | null> {
    const { store, reader, control } = this.deps;
    const threadId = store.get("brain.thread");
    const startedAt = Number(store.get("brain.startedAt"));
    const thread = threadId && startedAt ? reader.thread(threadId) : null;
    if (!thread) return null;
    const title = titleFor(startedAt);
    const outdated = (name: string): boolean => automatic.test(name) && name !== title;
    const failures: string[] = [];
    const attempt = async (work: Promise<void>): Promise<void> => work.catch((error) => void failures.push(errorText(error)));

    if (outdated(thread.title)) await attempt(control.rename(thread.threadId, title));
    const members = reader.groupOf(thread.threadId);
    if (members[0] && automatic.test(members[0].group.name)) {
      for (const member of members) {
        if (failures.length >= maxFailures) break;
        if (outdated(member.group.name)) await attempt(control.renameGroup(member.threadId, member.group, title));
      }
    }
    return failures[0] ?? null;
  }
}
