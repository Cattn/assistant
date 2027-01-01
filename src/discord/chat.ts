import type { Channel, Person, Place, Sender } from "../db.ts";
import type { SavedImages } from "../lib/images.ts";
import type { Part } from "../lib/text.ts";

export interface Outgoing {
  text?: string;
  files?: string[];
  parts?: Part[];
  replyTo?: string | null;
}

export interface TrustRequest {
  userId: string;
  reason: string;
}

export interface PostedNote {
  id: string;
  channel: Channel;
}

export type ForumState = "hidden" | "visible" | "missing";

export interface Forum {
  forumState(): ForumState;
  openPost(title: string, text: string, tag: string | null): Promise<string>;
  closePost(id: string): Promise<void>;
}

export interface Chat {
  send(channel: Place, message: Outgoing, sender?: Sender): Promise<string[]>;
  edit(messageId: string, text: string): Promise<string[]>;
  unsend(messageId: string): Promise<number>;
  link(messageId: string): Promise<string>;
  react(messageId: string, emoji: string): Promise<void>;
  typing(channel: Place): void;
  relay(person: Person, text: string): Promise<PostedNote>;
  askTrust(request: TrustRequest): Promise<void>;
  saveImages(messageId: string, max: number): Promise<SavedImages>;
}
