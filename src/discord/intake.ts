import type { GuestImage } from "../brain/guest.ts";
import { type Channel, leadOf, type Person, type Place, type Store, type StoredMessage, type Talk } from "../db.ts";
import type { SavedImages } from "../lib/images.ts";
import { errorText } from "../lib/log.ts";

export const missedAfter = 30_000;
export const editMaxAge = 6 * 3_600_000;
export const guestMaxAge = 6 * 3_600_000;
export const guestMaxMessages = 5;
export const guestMaxPeople = 5;
export const repliesPerHour = 12;
export const repliesPerDay = 40;
const pageSize = 100;
const sleepGap = 30_000;
const settleAfterWake = 10_000;
const maxHold = 120_000;
const sweepEvery = 60_000;
const firstRetry = 5_000;
const discordEpoch = 1_420_070_400_000;

export interface PostInfo {
  title: string;
  tags: string[];
}

export interface Incoming {
  post?: PostInfo;
  id: string;
  authorId: string;
  username: string;
  displayName: string;
  ignore: boolean;
  body: () => string;
  replyTo: string | null;
  forwarded: boolean;
  attachments: string[];
  createdAt: number;
  download: () => Promise<{ files: string[]; failed: string[] }>;
  images: () => Promise<GuestImage[]>;
  saveImages: () => Promise<SavedImages>;
}

export interface OwnerArrival {
  post?: PostInfo;
  message: StoredMessage;
  files: string[];
  failed: string[];
}

export interface OwnerEdit {
  before: StoredMessage;
  after: StoredMessage | null;
  recent: boolean;
}

export interface PersonArrival extends SavedImages {
  message: StoredMessage;
}

export interface IntakeEvents {
  owner(channel: Place, arrivals: OwnerArrival[], missed: boolean): void;
  ownerEdit(edit: OwnerEdit): void;
  person(person: Person, talk: Talk | null, arrivals: PersonArrival[]): void;
  guest(person: Person, messages: StoredMessage[], images: GuestImage[], missed: StoredMessage[]): void;
}

export interface IntakeDeps {
  store: Store;
  ownerId: string;
  hasChannel: (channel: Channel) => boolean;
  newPosts?: () => Promise<Place[]>;
  fetchAfter(channel: Place, after: string, limit: number): Promise<Incoming[]>;
  events: IntakeEvents;
  log: (message: string) => void;
}

const newer = (a: string, b: string): boolean => BigInt(a) > BigInt(b);
const byId = (a: Incoming, b: Incoming): number => (a.id === b.id ? 0 : newer(a.id, b.id) ? 1 : -1);
const idAt = (time: number): string => String(BigInt(time - discordEpoch) << 22n);

export class Intake {
  private readonly deps: IntakeDeps;
  private readonly taking = new Map<string, Promise<void>>();
  private readonly lastError = new Map<Place, string>();
  private running: Promise<void> | null = null;
  private again = false;
  private waiting = false;
  private holdUntil = 0;
  private settleUntil = 0;
  private retryAt = 0;
  private failures = 0;
  private sweepAt = 0;
  private lastPulse = 0;

  constructor(deps: IntakeDeps) {
    this.deps = deps;
  }

  pulse(now = Date.now()): boolean {
    const gap = this.lastPulse ? now - this.lastPulse : 0;
    this.lastPulse = now;
    if (gap > sleepGap) {
      this.deps.log(`Woke up after about ${Math.round(gap / 60_000)}m, checking for missed messages`);
      this.settleUntil = now + settleAfterWake;
      void this.recover(now);
    } else if (!this.running && now >= (this.waiting ? this.retryAt : this.sweepAt)) void this.run();
    return now >= this.settleUntil && (!this.waiting || now >= this.holdUntil);
  }

  recover(now = Date.now()): Promise<void> {
    if (!this.waiting) this.holdUntil = now + maxHold;
    this.waiting = true;
    return this.run();
  }

  async live(channel: Place, message: Incoming): Promise<void> {
    await this.track([message], async () => {
      if (Date.now() - message.createdAt > missedAfter) await this.recover();
      else await this.running;
      await this.take(channel, [message]);
    });
  }

  private run(): Promise<void> {
    if (this.running) this.again = true;
    else this.running = this.loop().finally(() => (this.running = null));
    return this.running!;
  }

  private async loop(): Promise<void> {
    let ok = true;
    do {
      this.again = false;
      ok = true;
      const posts = await this.deps.newPosts?.().catch((error) => {
        ok = false;
        this.deps.log(`Couldn't look for missed posts: ${errorText(error)}`);
        return [];
      });
      for (const channel of ["private", "secret", "public", ...(posts ?? [])] as Place[]) {
        try {
          await this.catchUp(channel);
          this.lastError.delete(channel);
        } catch (error) {
          ok = false;
          const text = errorText(error);
          if (this.lastError.get(channel) !== text) this.deps.log(`Couldn't check ${channel} for missed messages: ${text}`);
          this.lastError.set(channel, text);
        }
      }
    } while (this.again);
    this.failures = ok ? 0 : this.failures + 1;
    if (ok) this.waiting = false;
    this.retryAt = Date.now() + Math.min(sweepEvery, firstRetry * 2 ** Math.min(this.failures, 4));
    this.sweepAt = Date.now() + sweepEvery;
  }

  private start(channel: Place): string {
    const { store } = this.deps;
    const seen = store.get(`channel.${channel}.seen`);
    if (seen) return seen;
    const known = [store.lastFromPeople(channel), store.get(`channel.${channel}.since`)].filter((id) => id !== null);
    return known.length ? known.reduce((a, b) => (newer(a, b) ? a : b)) : idAt(Date.now());
  }

  private async catchUp(channel: Place): Promise<void> {
    const { store } = this.deps;
    if (!leadOf(channel) && !this.deps.hasChannel(channel as Channel)) return;
    const from = this.start(channel);
    const found: Incoming[] = [];
    let after = from;
    while (true) {
      const page = (await this.deps.fetchAfter(channel, after, pageSize)).filter((message) => newer(message.id, after)).sort(byId);
      found.push(...page);
      after = page.at(-1)?.id ?? after;
      if (page.length < pageSize) break;
    }
    await this.track(found, () => this.take(channel, found));
    const current = store.get(`channel.${channel}.seen`);
    if (!current || newer(after, current)) store.set(`channel.${channel}.seen`, after);
  }

  async edited(channel: Place, message: Incoming): Promise<void> {
    const { store, ownerId, events } = this.deps;
    await this.running;
    await this.taking.get(message.id);
    const own = message.authorId === ownerId;
    const recent = Date.now() - message.createdAt <= editMaxAge;
    const before = store.message(message.id);
    if (!before) {
      if (message.ignore || !recent) return;
      if (own) await this.takeOwner(channel, [message], false);
      else if (channel === "public") store.saveMessage(this.stored(channel, message));
      return;
    }
    const body = message.ignore ? "(changed to start with //, so it isn't for the bot)" : this.stored(channel, message).body;
    if (own && message.ignore) {
      return store.transaction(() => {
        store.forgetMessage(message.id);
        events.ownerEdit({ before, after: null, recent });
      });
    }
    if (body === before.body) return;
    store.transaction(() => {
      store.editMessage(message.id, body);
      if (own) events.ownerEdit({ before, after: { ...before, body }, recent });
    });
  }

  private async track(messages: Incoming[], take: () => Promise<void>): Promise<void> {
    const work = take();
    const done = work.catch(() => undefined);
    for (const { id } of messages) this.taking.set(id, done);
    try {
      await work;
    } finally {
      for (const { id } of messages) if (this.taking.get(id) === done) this.taking.delete(id);
    }
  }

  private async take(channel: Place, messages: Incoming[]): Promise<void> {
    const { store, ownerId } = this.deps;
    const now = Date.now();
    const fresh = messages.filter((message) => !message.ignore && !store.message(message.id));
    const own = fresh.filter((message) => message.authorId === ownerId);
    const missed = own.filter((message) => now - message.createdAt > missedAfter);
    if (missed.length) await this.takeOwner(channel, missed, true);
    for (const message of own) if (!missed.includes(message)) await this.takeOwner(channel, [message], false);
    if (channel === "public") await this.takeGuests(fresh.filter((message) => message.authorId !== ownerId), now);
  }

  private stored(channel: Place, message: Incoming): StoredMessage {
    return {
      id: message.id, channel, author_id: message.authorId, author_name: message.displayName, is_bot: 0,
      body: message.body() || (message.attachments.length ? "(just attachments)" : "(no text)"),
      reply_to: message.replyTo, attachments: JSON.stringify(message.attachments), created_at: message.createdAt, sender: null, post: null, layout: null,
    };
  }

  private async takeOwner(channel: Place, messages: Incoming[], missed: boolean): Promise<void> {
    const { store, events } = this.deps;
    const loaded: { incoming: Incoming; files: string[]; failed: string[] }[] = [];
    for (const incoming of messages) loaded.push({ incoming, ...(await incoming.download()) });
    store.transaction(() => {
      const arrivals = loaded
        .map(({ incoming, files, failed }) => ({ message: this.stored(channel, incoming), files, failed, ...(incoming.post ? { post: incoming.post } : {}) }))
        .filter(({ message }) => store.saveMessage(message));
      if (arrivals.length) events.owner(channel, arrivals, missed);
    });
    if (missed) this.deps.log(`Caught up on ${messages.length} missed ${channel} message${messages.length === 1 ? "" : "s"}`);
  }

  private forBrain(incoming: Incoming, now: number): { talk: Talk | null } | null {
    const { store } = this.deps;
    if (store.person(incoming.authorId)?.tier !== "trusted") return null;
    const talk = store.talkFor(incoming.authorId, incoming.createdAt, now);
    if (talk) return { talk };
    if (!incoming.replyTo || incoming.forwarded || now - incoming.createdAt > guestMaxAge) return null;
    const post = store.message(incoming.replyTo);
    return post?.channel === "public" && post.sender === "brain" ? { talk: null } : null;
  }

  private replyAllowed(userId: string): boolean {
    const { store } = this.deps;
    return store.consume(`reply:${userId}`, repliesPerHour, 3_600_000) && store.consume(`reply-day:${userId}`, repliesPerDay, 86_400_000);
  }

  private async takeGuests(messages: Incoming[], now: number): Promise<void> {
    const { store, events } = this.deps;
    const people = new Map<string, { incoming: Incoming; message: StoredMessage }[]>();
    const saved = new Map<string, SavedImages>();
    for (const incoming of messages) {
      if (!incoming.attachments.length || !this.forBrain(incoming, now)) continue;
      saved.set(incoming.id, await incoming.saveImages().catch((error) => ({ files: [], skipped: [`images on ${incoming.id}: ${errorText(error)}`] })));
    }
    store.transaction(() => {
      const arrived = Date.now();
      const groups = new Map<string, { userId: string; talk: Talk | null; arrivals: PersonArrival[] }>();
      for (const incoming of messages) {
        const message = this.stored("public", incoming);
        if (!store.saveMessage(message)) continue;
        store.seePerson(incoming.authorId, incoming.username, incoming.displayName, incoming.createdAt);
        const route = this.forBrain(incoming, arrived);
        if (route && (route.talk || this.replyAllowed(incoming.authorId))) {
          if (route.talk) store.useTalk(route.talk.id, 1, arrived);
          const key = `${incoming.authorId}:${route.talk?.id ?? "reply"}`;
          const group = groups.get(key) ?? { userId: incoming.authorId, talk: route.talk, arrivals: [] };
          const unsaved = incoming.attachments.length ? [`attachments on ${incoming.id} weren't fetched, \`show ${incoming.id} --files\` gets the images`] : [];
          group.arrivals.push({ message, ...(saved.get(incoming.id) ?? { files: [], skipped: unsaved }) });
          groups.set(key, group);
          continue;
        }
        if (now - incoming.createdAt <= guestMaxAge) people.set(incoming.authorId, [...(people.get(incoming.authorId) ?? []), { incoming, message }]);
      }
      for (const { userId, talk, arrivals } of groups.values()) events.person(store.person(userId)!, talk && store.talk(talk.id)!, arrivals);
    });
    const waiting = [...people].filter(([id]) => store.person(id)?.tier !== "blocked").sort(([, a], [, b]) => byId(b.at(-1)!.incoming, a.at(-1)!.incoming));
    for (const [id, all] of waiting.slice(0, guestMaxPeople).reverse()) {
      const chosen = all.slice(-guestMaxMessages);
      const images: GuestImage[] = [];
      for (const { incoming } of chosen) images.push(...await incoming.images().catch((error) => {
        this.deps.log(`Couldn't load a guest's image: ${errorText(error)}`);
        return [];
      }));
      const missed = chosen.filter(({ incoming }) => now - incoming.createdAt > missedAfter).map(({ message }) => message);
      events.guest(store.person(id)!, chosen.map(({ message }) => message), images.slice(-3), missed);
    }
  }
}
