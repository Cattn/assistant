import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ActionRowBuilder, ActivityType, ButtonBuilder, ButtonStyle, Client, ComponentType, DiscordAPIError, Events, GatewayIntentBits, MessageFlags, MessageReferenceType, OAuth2Scopes, Partials, PermissionFlagsBits, type PermissionOverwrites, RESTJSONErrorCodes,
  type AnyThreadChannel, ChannelType, type ForumChannel, type Message, type TextChannel,
} from "discord.js";
import type { Config } from "../config.ts";
import { type Channel, leadOf, leadPlace, type Person, type Place, relayAuthor, type Sender, type Store, type StoredMessage } from "../db.ts";
import type { GuestImage } from "../brain/guest.ts";
import { imageLimits, type SavedImages, saveImages } from "../lib/images.ts";
import { errorText } from "../lib/log.ts";
import { chunkMarkdown, forwardedBody, mentionedIds, nameThreads, type Part, redactSecrets, splitInline } from "../lib/text.ts";
import { localDate } from "../lib/time.ts";
import { shrinkVideo } from "../media.ts";
import type { Chat, Forum, ForumState, Outgoing, PostedNote, TrustRequest } from "./chat.ts";
import { arrange, attachmentNames, partsText } from "./layout.ts";
import { type Incoming, Intake, type IntakeEvents } from "./intake.ts";

const maxDownload = 200_000_000;
const maxGuestImage = 4_000_000;
const maxPings = 100;
const uploadLimit = [10_000_000, 10_000_000, 50_000_000, 100_000_000];
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export interface GatewayEvents extends IntakeEvents {
  postDeleted?(id: string): void;
  ownerReaction(channel: Place, messageId: string, emoji: string): void;
  ownerTyping(channel: Place, typing: boolean): void;
  connected(): void;
}

export interface GatewayDeps {
  config: Pick<Config, "homeDir" | "ownerId">;
  store: Store;
  secrets: string[];
  threadTitle: (threadId: string) => string | null;
  events: GatewayEvents;
  log: (message: string) => void;
}

export const invitePermissions = [
  PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.UseExternalEmojis,
  PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ManageThreads,
];

export const forumPermissions = [
  PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles,
];

export const visibleToOthers = (channel: TextChannel | ForumChannel, ownerId: string): boolean => {
  const { guild } = channel;
  const allowed = new Set([ownerId, guild.client.user.id, guild.members.me?.roles.botRole?.id]);
  if (channel.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) ?? true) return true;
  return channel.permissionOverwrites.cache.some((entry: PermissionOverwrites) => entry.allow.has(PermissionFlagsBits.ViewChannel) && !allowed.has(entry.id));
};

export const isAside = (text: string): boolean => text.trimStart().startsWith("//");

export const nameMentions = (text: string, botId: string, nameOf: (userId: string) => string | null): string =>
  text.replace(/<@!?(\d+)>/g, (_match, id: string) => (id === botId ? "@you" : `@${nameOf(id) ?? "someone"} (id ${id})`));

const isForward = (message: Message): boolean =>
  message.reference?.type === MessageReferenceType.Forward || message.messageSnapshots.size > 0;

const attachmentsOf = (message: Message) =>
  [message, ...message.messageSnapshots.values()].flatMap((part) => [...part.attachments.values()]);

const snapshotText = (message: Message): string => {
  const parts: string[] = [];
  for (const snapshot of message.messageSnapshots.values()) {
    parts.push(snapshot.content);
    // Gallery and embed URLs can point outside Discord. Describe them without fetching them.
    for (const part of snapshot.components) {
      if (part.type === ComponentType.TextDisplay) parts.push(part.content);
      if (part.type === ComponentType.MediaGallery) parts.push(...part.items.map(({ media }) => media.url));
    }
    for (const embed of snapshot.embeds) {
      parts.push(embed.title ?? "", embed.description ?? "", embed.url ?? "",
        ...embed.fields.map(({ name, value }) => `${name}: ${value}`),
        embed.footer?.text ?? "", embed.image?.url ?? "", embed.thumbnail?.url ?? "", embed.video?.url ?? "");
    }
  }
  for (const file of attachmentsOf(message)) parts.push(`attachment: ${file.name} (${file.url})`);
  return parts.filter(Boolean).join("\n") || "(Discord supplied no forwarded content)";
};

export class Gateway implements Chat, Forum {
  readonly client: Client;
  private readonly deps: GatewayDeps;
  private readonly intake: Intake;
  private started = false;

  constructor(deps: GatewayDeps) {
    this.deps = deps;
    this.intake = new Intake({
      store: deps.store,
      ownerId: deps.config.ownerId,
      hasChannel: (channel) => this.channelId(channel) !== null,
      newPosts: () => this.newPosts(),
      fetchAfter: async (channel, after, limit) => {
        const target = await this.textChannel(channel);
        return [...(await target.messages.fetch({ after, limit, cache: false })).values()].map((message) => this.incoming(message));
      },
      events: deps.events,
      log: deps.log,
    });
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions, GatewayIntentBits.GuildMessageTyping, GatewayIntentBits.MessageContent],
      partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
      allowedMentions: { parse: [], repliedUser: true },
    });
    const guard = (work: Promise<void>): void => void work.catch((error) => deps.log(`Discord event failed: ${errorText(error)}`));
    this.client.on(Events.MessageCreate, (message) => guard(this.onMessage(message)));
    this.client.on(Events.MessageUpdate, (_old, message) => guard(this.onEdit(message)));
    this.client.on(Events.MessageReactionAdd, (reaction, user) => {
      const channel = this.channelOf(reaction.message.channelId);
      if (!channel || user.id !== deps.config.ownerId) return;
      const target = deps.store.message(reaction.message.id);
      if (target?.author_id !== this.botId) return;
      deps.events.ownerReaction(channel, reaction.message.id, reaction.emoji.name ?? "an emoji");
    });
    this.client.on(Events.TypingStart, (typing) => {
      const channel = this.channelOf(typing.channel.id);
      if (channel && typing.user.id === deps.config.ownerId) deps.events.ownerTyping(channel, true);
    });
    this.client.on(Events.ThreadDelete, (post) => deps.events.postDeleted?.(post.id));
    for (const event of [Events.ShardReady, Events.ShardResume] as const) {
      this.client.on(event, () => {
        deps.events.connected();
        if (this.started) guard(this.intake.recover());
      });
    }
    this.client.on(Events.Error, (error) => deps.log(`Discord connection error: ${error.message}`));
  }

  get botId(): string {
    return this.client.user?.id ?? "";
  }

  get invite(): string {
    return this.client.generateInvite({ scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands], permissions: invitePermissions });
  }

  channelId(channel: Channel): string | null {
    return this.deps.store.get(`channel.${channel}`);
  }

  channelOf(id: string): Place | null {
    if (id === this.channelId("private")) return "private";
    if (id === this.channelId("public")) return "public";
    if (id === this.channelId("secret")) return "secret";
    return this.deps.store.lead(id) ? leadPlace(id) : null;
  }

  private forum(): ForumChannel | null {
    const id = this.deps.store.get("channel.assistants");
    const found = id ? this.client.channels.cache.get(id) : null;
    return found?.type === ChannelType.GuildForum ? found : null;
  }

  forumState(): ForumState {
    const forum = this.forum();
    return !forum ? "missing" : visibleToOthers(forum, this.deps.config.ownerId) ? "visible" : "hidden";
  }

  private async newPosts(): Promise<Place[]> {
    const forum = this.forum();
    const { store } = this.deps;
    const since = store.get("channel.assistants.since");
    if (!forum || !since) return [];
    const [active, archived] = await Promise.all([forum.threads.fetchActive(false), forum.threads.fetchArchived({ limit: 50 }, false)]);
    return [...active.threads.values(), ...archived.threads.values()].flatMap((post) => {
      const known = store.lead(post.id) !== undefined;
      if (!known && (post.ownerId !== this.deps.config.ownerId || BigInt(post.id) <= BigInt(since))) return [];
      const place = leadPlace(post.id);
      if (!store.get(`channel.${place}.since`)) store.set(`channel.${place}.since`, String(BigInt(post.id) - 1n));
      const seen = store.get(`channel.${place}.seen`);
      return !seen || BigInt(post.lastMessageId ?? post.id) > BigInt(seen) ? [place] : [];
    });
  }

  private placeOf(message: Message): Place | null {
    const place = this.channelOf(message.channelId);
    if (place) return place;
    const { channel } = message;
    const forum = this.deps.store.get("channel.assistants");
    return forum && channel?.isThread() && channel.parentId === forum && message.id === channel.id && message.author.id === this.deps.config.ownerId ? leadPlace(channel.id) : null;
  }

  async openPost(title: string, text: string, tag: string | null): Promise<string> {
    const forum = this.forum();
    if (!forum) throw new Error("The assistants forum isn't set up. They can make it with /setup.");
    this.assertPostsHidden();
    const [first = "", ...rest] = chunkMarkdown(this.clean("secret", text));
    const appliedTags = forum.availableTags.filter((entry) => entry.name === tag).map((entry) => entry.id);
    const post = await forum.threads.create({ name: title, autoArchiveDuration: 10_080, appliedTags, message: { content: first } });
    const place = leadPlace(post.id);
    this.record(place, { id: post.id, createdTimestamp: post.createdTimestamp ?? Date.now() }, first, [], null, "lead", post.id);
    for (const chunk of rest) this.record(place, await post.send({ content: chunk }), chunk, [], null, "lead", post.id);
    await post.members.add(this.deps.config.ownerId).catch((error) => this.deps.log(`Couldn't add the owner to a post: ${errorText(error)}`));
    return post.id;
  }

  async closePost(id: string): Promise<void> {
    const post = await this.client.channels.fetch(id);
    if (post?.isThread()) await post.setArchived(true);
  }

  private assertPostsHidden(): void {
    if (this.forumState() !== "hidden") throw new Error("The assistants forum is visible to other people or gone, so nothing was posted.");
  }

  async login(token: string): Promise<void> {
    const ready = new Promise<void>((resolve) => this.client.once(Events.ClientReady, () => resolve()));
    await this.client.login(token);
    await ready;
    this.started = true;
    await this.intake.recover();
  }

  ready(): boolean {
    return this.intake.pulse();
  }

  private incoming(message: Message): Incoming {
    const known = this.deps.store.person(message.author.id);
    const attachments = attachmentsOf(message);
    const forwarded = isForward(message);
    return {
      ...(message.channel?.isThread() ? { post: { title: message.channel.name, tags: this.tagNames(message.channel) } } : {}),
      id: message.id,
      authorId: message.author.id,
      username: message.author.username,
      displayName: message.member?.displayName ?? (known?.username === message.author.username ? known.display_name : message.author.displayName),
      ignore: message.author.bot || message.system || isAside(message.content),
      body: () => forwarded ? forwardedBody(this.readable(message), snapshotText(message)) : this.readable(message),
      replyTo: forwarded ? null : message.reference?.messageId ?? null,
      forwarded,
      attachments: attachments.map((attachment, index) => forwarded ? `forwarded file ${index + 1}` : attachment.name),
      createdAt: message.createdTimestamp,
      download: () => this.download(message),
      images: () => this.images(message),
      saveImages: () => this.keepImages(message, imageLimits.perMessage),
    };
  }

  private tagNames(post: AnyThreadChannel): string[] {
    return this.forum()?.availableTags.filter((tag) => post.appliedTags.includes(tag.id)).map((tag) => tag.name) ?? [];
  }

  private async textChannel(channel: Place): Promise<TextChannel> {
    const lead = leadOf(channel);
    if (lead) {
      const post = await this.client.channels.fetch(lead);
      if (!post?.isThread() || post.parentId !== this.deps.store.get("channel.assistants")) throw new Error("That post is gone.");
      this.assertPostsHidden();
      return post as unknown as TextChannel;
    }
    if (channel !== "private" && channel !== "public" && channel !== "secret") throw new Error("No such channel.");
    const id = this.channelId(channel);
    if (!id) throw new Error(`The ${channel} channel isn't set up. Run /setup in Discord.`);
    const found = await this.client.channels.fetch(id);
    if (!found?.isTextBased() || !("guild" in found)) throw new Error(`The ${channel} channel is gone. Run /setup in Discord.`);
    return found as TextChannel;
  }

  private readable(message: Message): string {
    return nameMentions(message.content, this.botId, (id) =>
      message.mentions.members?.get(id)?.displayName ?? message.mentions.users.get(id)?.displayName ?? this.deps.store.person(id)?.display_name ?? null);
  }

  private async onMessage(message: Message): Promise<void> {
    const channel = this.placeOf(message);
    if (!channel) return;
    if (message.author.id === this.deps.config.ownerId) this.deps.events.ownerTyping(channel, false);
    await this.intake.live(channel, this.incoming(message));
  }

  private async onEdit(message: Message): Promise<void> {
    const channel = this.placeOf(message);
    if (!channel || message.author.bot || message.editedTimestamp === null) return;
    if (message.content || message.attachments.size || message.messageSnapshots.size) await this.intake.edited(channel, this.incoming(message));
  }

  private async images(message: Message): Promise<GuestImage[]> {
    const images: GuestImage[] = [];
    for (const attachment of attachmentsOf(message).slice(0, 3)) {
      const type = attachment.contentType?.split(";")[0] ?? "";
      if (!imageTypes.has(type) || attachment.size > maxGuestImage) continue;
      const response = await fetch(attachment.url, { signal: AbortSignal.timeout(20_000) });
      if (response.ok) images.push({ mediaType: type as GuestImage["mediaType"], data: Buffer.from(await response.arrayBuffer()).toString("base64") });
    }
    return images;
  }

  private keepImages(message: Message, max: number): Promise<SavedImages> {
    const attached = attachmentsOf(message).map(({ url, size, contentType }) => ({ url, size, type: contentType }));
    const sources = attached.length || isForward(message) ? attached : message.components.flatMap((part) =>
      part.type === ComponentType.MediaGallery ? part.items.map(({ media }) => ({ url: media.url, size: 0, type: media.data.content_type ?? null })) : []);
    return saveImages(join(this.deps.config.homeDir, "inbox", localDate()), message.id, sources, max);
  }

  async saveImages(messageId: string, max: number): Promise<SavedImages> {
    const stored = this.deps.store.message(messageId);
    if (!stored) throw new Error("No message with that id.");
    const channel = await this.textChannel(stored.channel);
    return this.keepImages(await channel.messages.fetch({ message: messageId, cache: false, force: true }), max);
  }

  private async download(message: Message): Promise<{ files: string[]; failed: string[] }> {
    if (isForward(message)) {
      const { files, skipped } = await this.keepImages(message, imageLimits.perMessage);
      return { files, failed: skipped.map((reason) => reason.match(/^attachment (\d+) /)?.[1] ?? "from forward") };
    }
    const files: string[] = [];
    const failed: string[] = [];
    const folder = join(this.deps.config.homeDir, "inbox", localDate());
    for (const [index, attachment] of [...message.attachments.values()].entries()) {
      try {
        if (attachment.size > maxDownload) throw new Error("too large");
        const response = await fetch(attachment.url, { signal: AbortSignal.timeout(120_000) });
        if (!response.ok) throw new Error(`status ${response.status}`);
        mkdirSync(folder, { recursive: true });
        const safe = basename(attachment.name).replace(/[^\w.-]+/g, "_").slice(-80);
        const file = join(folder, `${message.id}-${index}-${safe}`);
        writeFileSync(file, Buffer.from(await response.arrayBuffer()));
        files.push(file);
      } catch (error) {
        this.deps.log(`Couldn't download ${attachment.name}: ${errorText(error)}`);
        failed.push(attachment.name);
      }
    }
    return { files, failed };
  }

  private async fit(file: string, limit: number): Promise<string> {
    const size = statSync(file).size;
    if (size <= limit) return file;
    if (/\.(mp4|mov|mkv|webm|avi)$/i.test(file)) return shrinkVideo(this.deps.config.homeDir, file, limit - 500_000);
    throw new Error(`${basename(file)} is ${(size / 1e6).toFixed(1)} MB, the limit here is ${limit / 1e6} MB.`);
  }

  private clean(channel: Place, text: string): string {
    return redactSecrets(nameThreads(text, (id) => (channel === "public" ? null : this.deps.threadTitle(id))), this.deps.secrets);
  }

  private pings(...texts: string[]): { allowedMentions: { parse: []; users: string[]; repliedUser: true } } {
    const users = [...new Set(texts.flatMap(mentionedIds))].filter((id) => id === this.deps.config.ownerId || this.deps.store.person(id)?.tier === "trusted");
    return { allowedMentions: { parse: [], users: users.slice(0, maxPings), repliedUser: true } };
  }

  async send(channel: Place, message: Outgoing, sender: Sender = "brain"): Promise<string[]> {
    const target = await this.textChannel(channel);
    if (channel === "secret") this.assertHidden(target);
    const limit = uploadLimit[target.guild.premiumTier] ?? uploadLimit[0]!;
    const files = await Promise.all((message.files ?? []).slice(0, 10).map((file) => this.fit(file, limit)));
    const arranged = sender !== "guest" && message.parts ? await this.sendParts(channel, target, message.parts, files, message.replyTo ?? null, sender) : null;
    if (arranged) return [arranged];
    const chunks = chunkMarkdown(this.clean(channel, message.text ?? ""));
    if (!chunks.length && files.length) chunks.push("");
    const ids: string[] = [];
    for (const [index, chunk] of chunks.entries()) {
      const last = index === chunks.length - 1;
      const sent = await target.send({
        ...(chunk ? { content: chunk } : {}),
        ...(sender === "brain" ? this.pings(chunk) : {}),
        ...(last && files.length ? { files } : {}),
        ...(index === 0 && message.replyTo ? { reply: { messageReference: message.replyTo, failIfNotExists: false } } : {}),
      });
      this.record(channel, sent, chunk || "(just attachments)", last ? files : [], message.replyTo ?? null, sender, ids[0] ?? sent.id);
      ids.push(sent.id);
    }
    return ids;
  }

  private cleanParts(channel: Place, parts: Part[]): Part[] | null {
    const clean = parts.map((part) => ("text" in part ? { text: this.clean(channel, part.text) } : part));
    return partsText(clean) === this.clean(channel, partsText(parts)) ? clean : null;
  }

  private async sendParts(channel: Place, target: TextChannel, parts: Part[], files: string[], replyTo: string | null, sender: Sender): Promise<string | null> {
    const names = attachmentNames(files.map((file) => basename(file)));
    const clean = this.cleanParts(channel, parts);
    if (!clean || parts.filter((part) => "file" in part).length !== files.length) return null;
    let next = 0;
    const placed = clean.map((part) => ("file" in part ? { file: names[next++]! } : part));
    const components = arrange(placed);
    if (!components) return null;
    try {
      const sent = await target.send({
        ...(sender === "brain" ? this.pings(...clean.flatMap((part) => ("text" in part ? [part.text] : []))) : {}),
        components, flags: MessageFlags.IsComponentsV2, files: files.map((attachment, index) => ({ attachment, name: names[index]! })),
        ...(replyTo ? { reply: { messageReference: replyTo, failIfNotExists: false } } : {}),
      });
      this.record(channel, sent, partsText(placed) || "(just attachments)", names, replyTo, sender, sent.id, "parts");
      return sent.id;
    } catch (error) {
      if (!(error instanceof DiscordAPIError) || error.status >= 500) throw error;
      this.deps.log(`Discord refused files between text, posting them at the bottom: ${errorText(error)}`);
      return null;
    }
  }

  private async editParts(target: TextChannel, post: StoredMessage, text: string): Promise<void> {
    const names = JSON.parse(post.attachments) as string[];
    const parts = (splitInline(text) ?? [{ text }]).map((part) => ("file" in part ? { file: basename(part.file) } : part));
    const placed = parts.flatMap((part) => ("file" in part ? [part.file] : []));
    if (placed.some((name) => !names.includes(name))) throw new Error(`An edit can't add files. The ones on this post are ${names.join(", ")}.`);
    const rest = names.filter((name) => !placed.includes(name)).map((file) => ({ file }));
    const clean = this.cleanParts(post.channel, parts) ?? [{ text: this.clean(post.channel, partsText(parts)) }, ...placed.map((file) => ({ file }))];
    const components = arrange([...clean, ...rest]);
    if (!components) throw new Error("That's too long for a post with files between the text, so nothing was changed. Shorten it, or unsend it and post again.");
    await target.messages.edit(post.id, { components, flags: MessageFlags.IsComponentsV2 });
    this.deps.store.editMessage(post.id, partsText(clean) || "(just attachments)");
  }

  private ownPost(messageId: string): StoredMessage[] {
    const stored = this.deps.store.message(messageId);
    if (!stored) throw new Error("No message with that id.");
    if (!stored.is_bot || stored.sender !== "brain") throw new Error("That isn't one of your own posts, so it was left alone.");
    return this.deps.store.postParts(stored);
  }

  async edit(messageId: string, text: string): Promise<string[]> {
    const parts = this.ownPost(messageId);
    const { channel } = parts[0]!;
    const target = await this.textChannel(channel);
    if (channel === "secret") this.assertHidden(target);
    if (parts[0]!.layout === "parts") {
      await this.editParts(target, parts[0]!, text);
      return [parts[0]!.id];
    }
    if (splitInline(text)) throw new Error("An edit can't put files between the text of a normal post. Unsend it and post again.");
    const chunks = chunkMarkdown(this.clean(channel, text));
    if (!chunks.length) throw new Error("Nothing to change it to. Use unsend to remove it.");
    if (chunks.length > parts.length) throw new Error(`That needs ${chunks.length} messages and the post has ${parts.length}, so nothing was changed. Shorten it, or unsend it and post again.`);
    const last = parts.at(-1)!;
    const kept = last.attachments === "[]" ? parts.slice(0, chunks.length) : [...parts.slice(0, chunks.length - 1), last];
    for (const [index, part] of kept.entries()) {
      await target.messages.edit(part.id, { content: chunks[index]! });
      this.deps.store.editMessage(part.id, chunks[index]!);
    }
    for (const part of parts) if (!kept.includes(part)) await this.remove(target, part.id);
    return kept.map((part) => part.id);
  }

  async unsend(messageId: string): Promise<number> {
    const parts = this.ownPost(messageId);
    const target = await this.textChannel(parts[0]!.channel);
    for (const part of parts) await this.remove(target, part.id);
    return parts.length;
  }

  private async remove(channel: TextChannel, messageId: string): Promise<void> {
    await channel.messages.delete(messageId).catch((error: { code?: unknown }) => {
      if (error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
    });
    this.deps.store.forgetMessage(messageId);
  }

  private assertHidden(channel: TextChannel): void {
    if (visibleToOthers(channel, this.deps.config.ownerId)) throw new Error("The secret channel is visible to other people, so nothing was posted. Tell them to hide it or run /setup.");
  }

  async link(messageId: string): Promise<string> {
    const stored = this.deps.store.message(messageId);
    if (!stored) throw new Error("No message with that id.");
    return `${(await this.textChannel(stored.channel)).url}/${messageId}`;
  }

  private record(channel: Place, sent: Pick<Message, "id" | "createdTimestamp">, body: string, files: string[], replyTo: string | null, sender: Sender | null, post: string | null = null, layout: StoredMessage["layout"] = null, author = this.botId, name = "you"): void {
    this.deps.store.saveMessage({
      id: sent.id, channel, author_id: author, author_name: name, is_bot: 1, body, reply_to: replyTo,
      attachments: JSON.stringify(files.map((file) => basename(file))), created_at: sent.createdTimestamp, sender, post, layout,
    });
  }

  async relay(person: Person, text: string): Promise<PostedNote> {
    const channel = this.deps.store.noticeChannel();
    const target = await this.textChannel(channel);
    if (channel === "secret") this.assertHidden(target);
    const quoted = text.split("\n").map((line) => `> ${line}`).join("\n");
    const sent = await target.send({ content: `**${person.display_name}** (${person.username}, ${person.tier}) wanted me to pass this on:\n${quoted}` });
    this.record(channel, sent, text, [], null, null, null, null, relayAuthor, `${person.display_name} (id ${person.user_id}, ${person.tier})`);
    return { id: sent.id, channel };
  }

  async react(messageId: string, emoji: string): Promise<void> {
    const stored = this.deps.store.message(messageId);
    if (!stored) throw new Error("No message with that id.");
    const channel = await this.textChannel(stored.channel);
    await channel.messages.react(messageId, emoji);
  }

  setStatus(text: string | null): void {
    this.client.user?.setPresence({ activities: text ? [{ name: text, type: ActivityType.Custom }] : [] });
  }

  typing(channel: Place): void {
    void this.textChannel(channel).then((target) => target.sendTyping()).catch(() => undefined);
  }

  async askTrust(request: TrustRequest): Promise<void> {
    const person = this.deps.store.person(request.userId);
    if (!person) throw new Error("No person with that id.");
    const channel = this.deps.store.noticeChannel();
    const target = await this.textChannel(channel);
    if (channel === "secret") this.assertHidden(target);
    const button = (action: string, label: string, style: ButtonStyle): ButtonBuilder =>
      new ButtonBuilder().setCustomId(`trust:${action}:${person.user_id}`).setLabel(label).setStyle(style);
    const sent = await target.send({
      content: `trust **${person.display_name}** (${person.username}, id ${person.user_id})? ${person.message_count} messages so far\n> ${request.reason}`,
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
        button("trusted", "Trust", ButtonStyle.Success), button("known", "Not now", ButtonStyle.Secondary), button("blocked", "Block", ButtonStyle.Danger),
      )],
      flags: MessageFlags.SuppressEmbeds,
    });
    this.record(channel, sent, `asked whether to trust user ${person.user_id}`, [], null, null);
  }
}
