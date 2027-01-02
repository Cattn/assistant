import type { InboxItem, InboxSource, Place, Store } from "../db.ts";
import type { OwnerArrival, OwnerEdit } from "../discord/intake.ts";
import { editedMessage, missedMessages, ownerMessage, withdrawnMessage } from "./envelope.ts";

export interface OwnerMessagesDeps {
  store: Store;
  ownerId: string;
  sending: (itemId: number) => boolean;
}

type Arrived = Extract<InboxSource, { type: "messages" }>;

export class OwnerMessages {
  private readonly deps: OwnerMessagesDeps;

  constructor(deps: OwnerMessagesDeps) {
    this.deps = deps;
  }

  private write(arrivals: OwnerArrival[], missed: boolean): string {
    const { store, ownerId } = this.deps;
    if (missed) return missedMessages(store, ownerId, arrivals);
    const { message, files, failed } = arrivals[0]!;
    return ownerMessage(store, ownerId, message, files, failed);
  }

  arrived(channel: Place, arrivals: OwnerArrival[], missed: boolean): number[] {
    return (missed ? [arrivals] : arrivals.map((arrival) => [arrival])).map((group) =>
      this.deps.store.lane(channel).enqueue({
        kind: "message", target: channel, body: this.write(group, missed), replyTo: group.at(-1)!.message.id,
        source: { type: "messages", missed, arrivals: group.map(({ message, files, failed }) => ({ id: message.id, files, failed })) },
      }));
  }

  edited({ before, after, recent }: OwnerEdit): void {
    const { store } = this.deps;
    const lane = store.lane(before.channel);
    const waiting = lane.pendingInbox().filter((item) => !this.deps.sending(item.id));
    const unread = waiting.find((item) => item.source?.type === "messages" && item.source.arrivals.some(({ id }) => id === before.id));
    if (unread) return this.rewrite(unread, unread.source as Arrived);
    const earlier = waiting.find((item) => item.source?.type === "edit" && item.source.id === before.id);
    const known = earlier?.source?.type === "edit" ? earlier.source.before : before.body;
    if (earlier) store.dropInbox(earlier.id);
    if (!recent || after?.body === known) return;
    lane.enqueue({
      kind: "message", target: before.channel, replyTo: before.id, source: { type: "edit", id: before.id, before: known },
      body: after ? editedMessage(after, known) : withdrawnMessage(before),
    });
  }

  private rewrite(item: InboxItem, source: Arrived): void {
    const { store } = this.deps;
    const kept = source.arrivals.flatMap(({ id, files, failed }) => {
      const message = store.message(id);
      return message ? [{ message, files, failed }] : [];
    });
    if (!kept.length) return store.dropInbox(item.id);
    store.rewriteInbox(item.id, this.write(kept, source.missed), kept.at(-1)!.message.id, { ...source, arrivals: source.arrivals.filter(({ id }) => kept.some(({ message }) => message.id === id)) });
  }
}
