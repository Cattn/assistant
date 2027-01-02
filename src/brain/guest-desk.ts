import type { Config } from "../config.ts";
import type { Person, Store, StoredMessage, Talk } from "../db.ts";
import type { Chat } from "../discord/chat.ts";
import type { PersonArrival } from "../discord/intake.ts";
import { imageLimits } from "../lib/images.ts";
import { errorText } from "../lib/log.ts";
import { type GuestImage, guestPausedUntil } from "./guest.ts";

export interface GuestRun {
  person: Person;
  messages: StoredMessage[];
  images: GuestImage[];
  missed: StoredMessage[];
  signal: AbortSignal;
}

export interface GuestDeskDeps {
  config: Pick<Config, "guest">;
  store: Store;
  chat: Pick<Chat, "send" | "react" | "typing" | "saveImages">;
  ask: (run: GuestRun) => Promise<string>;
  toBrain: (person: Person, talk: Talk, arrivals: PersonArrival[]) => void;
  screen?: (person: Person, messages: StoredMessage[]) => Promise<{ reply: string | null } | null>;
  log: (message: string) => void;
  pauseMs?: number;
}

interface Waiting {
  timer: NodeJS.Timeout;
  messages: StoredMessage[];
  images: GuestImage[];
  missed: StoredMessage[];
}

export class GuestDesk {
  private readonly deps: GuestDeskDeps;
  private readonly waiting = new Map<string, Waiting>();
  private readonly running = new Map<AbortController, { userId: string; messages: StoredMessage[] }>();

  constructor(deps: GuestDeskDeps) {
    this.deps = deps;
  }

  queue(person: Person, messages: StoredMessage[], images: GuestImage[], missed: StoredMessage[]): void {
    const id = person.user_id;
    const earlier = this.waiting.get(id);
    clearTimeout(earlier?.timer);
    const next = {
      messages: [...(earlier?.messages ?? []), ...messages],
      images: [...(earlier?.images ?? []), ...images].slice(-3),
      missed: [...(earlier?.missed ?? []), ...missed],
    };
    const timer = setTimeout(() => {
      this.waiting.delete(id);
      void this.answer(id, next).catch((error) => this.deps.log(`Guest reply failed: ${errorText(error)}`));
    }, this.deps.pauseMs ?? 2_500);
    this.waiting.set(id, { timer, ...next });
  }

  async takeOver(userId: string): Promise<number> {
    const queued = this.waiting.get(userId);
    clearTimeout(queued?.timer);
    this.waiting.delete(userId);
    const messages = [...(queued?.messages ?? [])];
    for (const [abort, run] of this.running) {
      if (run.userId !== userId) continue;
      messages.unshift(...run.messages);
      this.running.delete(abort);
      abort.abort();
    }
    return this.handOver(userId, messages);
  }

  private async handOver(userId: string, messages: StoredMessage[]): Promise<number> {
    const { store, chat } = this.deps;
    if (!messages.length) return 0;
    const arrivals: PersonArrival[] = [];
    for (const message of messages) {
      const saved = message.attachments === "[]"
        ? { files: [], skipped: [] }
        : await chat.saveImages(message.id, imageLimits.perMessage).catch((error) => ({ files: [], skipped: [`images on ${message.id}: ${errorText(error)}`] }));
      arrivals.push({ message, ...saved });
    }
    const talk = store.talkFor(userId, Date.now());
    if (!talk) {
      this.queue(store.person(userId)!, messages, [], []);
      return 0;
    }
    store.transaction(() => {
      store.useTalk(talk.id, arrivals.length);
      this.deps.toBrain(store.person(userId)!, store.talk(talk.id)!, arrivals);
    });
    return arrivals.length;
  }

  private async answer(userId: string, { messages, images, missed }: Omit<Waiting, "timer">): Promise<void> {
    const { store, chat, config } = this.deps;
    const person = store.person(userId);
    const message = messages.at(-1);
    if (!person || !message || person.tier === "blocked") return;
    if (store.talkFor(userId, Date.now())) return void (await this.handOver(userId, messages));
    const allowed = guestPausedUntil(store, userId) === null
      && store.consume(`guest:${userId}`, config.guest.perPersonPer10Min, 600_000)
      && store.consume("guest:all", config.guest.perHour, 3_600_000);
    if (!allowed) return void (await chat.react(message.id, "⏳").catch(() => undefined));
    const abort = new AbortController();
    this.running.set(abort, { userId, messages });
    chat.typing("public");
    const typing = setInterval(() => chat.typing("public"), 8_000);
    try {
      const blocked = person.tier === "trusted" ? null : await this.deps.screen?.(person, messages).catch((error) => {
        this.deps.log(`Couldn't screen a guest message: ${errorText(error)}`);
        return null;
      });
      if (abort.signal.aborted) return;
      if (blocked) {
        this.running.delete(abort);
        if (blocked.reply) await chat.send("public", { text: blocked.reply, replyTo: message.id }, "guest");
        return;
      }
      const text = await this.deps.ask({ person, messages, images, missed, signal: abort.signal });
      if (abort.signal.aborted) return;
      this.running.delete(abort);
      if (text) await chat.send("public", { text, replyTo: message.id }, "guest");
    } catch (error) {
      if (abort.signal.aborted) return;
      this.deps.log(`Guest reply failed: ${errorText(error)}`);
      await chat.react(message.id, "⚠️").catch(() => undefined);
    } finally {
      clearInterval(typing);
      this.running.delete(abort);
    }
  }
}
