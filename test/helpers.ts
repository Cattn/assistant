import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { type CommandDeps, runCommand } from "../src/commands.ts";
import { type Channel, type Place, type Sender, Store, type StoredMessage } from "../src/db.ts";
import type { Chat, Outgoing, PostedNote, TrustRequest } from "../src/discord/chat.ts";
import { Gateway } from "../src/discord/gateway.ts";
import type { SavedImages } from "../src/lib/images.ts";
import type { ThreadInfo } from "../src/t3/reader.ts";

export const ownerId = "100000000000000001";
export const strangerId = "200000000000000002";

export const tempDir = (): string => mkdtempSync(join(tmpdir(), "assistant-test-"));

export class FakeChat implements Chat {
  sent: { channel: Channel; message: Outgoing }[] = [];
  reactions: [string, string][] = [];
  relayed: string[] = [];
  senders: Sender[] = [];
  noteChannel: Channel = "secret";
  trust: TrustRequest[] = [];
  async send(channel: Channel, message: Outgoing, sender: Sender = "brain"): Promise<string[]> {
    this.senders.push(sender);
    this.sent.push({ channel, message });
    return [String(this.sent.length)];
  }
  edits: [string, string][] = [];
  unsent: string[] = [];
  async edit(messageId: string, text: string): Promise<string[]> {
    this.edits.push([messageId, text]);
    return [messageId];
  }
  async unsend(messageId: string): Promise<number> {
    this.unsent.push(messageId);
    return 1;
  }
  async link(messageId: string): Promise<string> {
    return `https://discord.com/channels/1/2/${messageId}`;
  }
  async react(messageId: string, emoji: string): Promise<void> {
    this.reactions.push([messageId, emoji]);
  }
  typing(): void {}
  async relay(_person: unknown, text: string): Promise<PostedNote> {
    this.relayed.push(text);
    return { id: `note${this.relayed.length}`, channel: this.noteChannel };
  }
  images: Record<string, SavedImages> = {};
  async saveImages(messageId: string): Promise<SavedImages> {
    return this.images[messageId] ?? { files: [], skipped: [] };
  }
  async askTrust(request: TrustRequest): Promise<void> {
    this.trust.push(request);
  }
}

export const message = (values: Partial<StoredMessage> = {}): StoredMessage => ({
  id: "1", channel: "public", author_id: strangerId, author_name: "stranger", is_bot: 0, body: "hi",
  reply_to: null, attachments: "[]", created_at: Date.now(), sender: null, post: null, layout: null, ...values,
});

export const thread = (values: Partial<ThreadInfo> = {}): ThreadInfo => ({
  threadId: "t1", projectId: "p1", title: "a thread", state: "working", settled: false, settledAt: null, snoozed: false,
  runId: "r1", runStatus: "running", provider: "p", model: "m", runtimeMode: "full-access", createdBy: "user",
  updatedAt: new Date().toISOString(), createdAt: new Date().toISOString(), prs: [], ...values,
});

export const token = "super-secret-bot-token";

export const fakeDiscord = () => {
  const store = new Store(":memory:");
  const posts = new Map<string, string>();
  const typing: [Place, boolean][] = [];
  const connects: number[] = [];
  const raw = new Map<string, Record<string, unknown>>();
  const state = { secretVisible: false, next: 100, refuse: null as Error | null };
  const channelOf: Record<string, Channel> = { "11": "private", "12": "public", "13": "secret" };
  for (const [id, name] of Object.entries(channelOf)) store.set(`channel.${name}`, id);
  const channel = (id: string) => ({
    id, url: `https://discord.com/channels/1/${id}`, isTextBased: () => true,
    guild: { premiumTier: 0, client: { user: { id: "bot" } }, members: { me: { roles: { botRole: null } } }, roles: { everyone: {} } },
    permissionsFor: () => new PermissionsBitField(state.secretVisible ? PermissionFlagsBits.ViewChannel : 0n),
    permissionOverwrites: { cache: { some: () => false } },
    send: async (payload: { content?: string; components?: unknown[] }) => {
      if (payload.components && state.refuse) throw state.refuse;
      const sent = String(state.next++);
      posts.set(sent, payload.content ?? "");
      raw.set(sent, payload);
      return { id: sent, createdTimestamp: Date.now() + state.next };
    },
    messages: {
      edit: async (messageId: string, payload: { content?: string }) => {
        posts.set(messageId, payload.content ?? "");
        raw.set(messageId, payload);
      },
      delete: async (messageId: string) => {
        if (!posts.delete(messageId)) throw Object.assign(new Error("Unknown Message"), { code: 10008 });
      },
    },
  });
  const gateway = new Gateway({
    config: { homeDir: ".", ownerId }, store, secrets: [token], log: () => undefined,
    threadTitle: () => "Homepage redesign",
    events: { owner: () => undefined, person: () => undefined, guest: () => undefined, connected: () => connects.push(1), ownerEdit: () => undefined, ownerReaction: () => undefined, ownerTyping: (name, on) => typing.push([name, on]) },
  });
  gateway.client.channels.fetch = (async (id: string) => channel(id)) as unknown as typeof gateway.client.channels.fetch;
  const deps = { config: { homeDir: ".", t3Home: ".", ownerId }, store, chat: gateway } as unknown as CommandDeps;
  const run = (...argv: string[]): Promise<string> => runCommand(deps, { argv, stdin: "from stdin", cwd: "." });
  return { connects, store, posts, raw, typing, state, gateway, run };
};

export const unused = async (): Promise<never> => {
  throw new Error("This test shouldn't get here.");
};
