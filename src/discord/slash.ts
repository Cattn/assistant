import { usageMessages, usageSuggestions } from "./usage.ts";
import type { LimitsReport } from "../t3/limits.ts";
import {
  ActionRowBuilder, ChannelType, type ForumChannel, type ChatInputCommandInteraction, Events, type Guild, type Interaction, MessageFlags, OverwriteType, PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuBuilder, type StringSelectMenuInteraction, type TextChannel,
} from "discord.js";
import type { Store, Tier } from "../db.ts";
import { errorText } from "../lib/log.ts";
import { chunkMarkdown, oneLine } from "../lib/text.ts";
import { ago } from "../lib/time.ts";
import type { LinkedEnvironment } from "../t3/linked.ts";
import { forumPermissions, type Gateway, visibleToOthers } from "./gateway.ts";

export const allMachines = "all";
export const thisMachine = "here";
const menuId = "threads:machine";
const maxOptions = 25;

export interface SlashDeps {
  gateway: Gateway;
  store: Store;
  ownerId: string;
  threads: (machine: string) => Promise<string>;
  machines: () => Promise<LinkedEnvironment[]>;
  activity: () => Promise<string>;
  usage: () => Promise<LimitsReport>;
  watchers: (stop: string | null) => string;
  status: () => string;
  fresh: () => Promise<void>;
  leadTags: () => string[];
  forumReady: () => Promise<void>;
  log: (message: string) => void;
}

const tiers: Tier[] = ["trusted", "known", "blocked"];

const commands = [
  new SlashCommandBuilder().setName("setup").setDescription("Pick or create the private, public and secret channels")
    .addChannelOption((option) => option.setName("private").setDescription("Existing channel where only you talk to it").addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option.setName("public").setDescription("Existing channel for everyone").addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option.setName("secret").setDescription("Existing channel only you can see").addChannelTypes(ChannelType.GuildText))
    .addChannelOption((option) => option.setName("assistants").setDescription("Optional: existing forum only you can see, where each post is its own assistant").addChannelTypes(ChannelType.GuildForum))
    .addBooleanOption((option) => option.setName("make_assistants").setDescription("Optional: make that forum")),
  new SlashCommandBuilder().setName("threads").setDescription("T3 threads: needs you, working, inactive, recently settled"),
  new SlashCommandBuilder().setName("activity").setDescription("Recent commits and PRs"),
  new SlashCommandBuilder().setName("usage").setDescription("T3 Code usage limits, account balances and resets")
    .addStringOption(option => option.setName("provider").setDescription("Show only this provider").setAutocomplete(true)),
  new SlashCommandBuilder().setName("watchers").setDescription("What the bot is watching for, and its reminders")
    .addStringOption((option) => option.setName("stop").setDescription("A watcher to stop, or all")),
  new SlashCommandBuilder().setName("trust").setDescription("Set how much someone is trusted")
    .addUserOption((option) => option.setName("user").setDescription("Who").setRequired(true))
    .addStringOption((option) => option.setName("level").setDescription("Level").setRequired(true).addChoices(...tiers.map((tier) => ({ name: tier, value: tier })))),
  new SlashCommandBuilder().setName("people").setDescription("Who the bot knows"),
  new SlashCommandBuilder().setName("status").setDescription("Is everything running"),
  new SlashCommandBuilder().setName("fresh").setDescription("Save memory and clear the thread's context"),
].map((command) => command.setDefaultMemberPermissions(PermissionFlagsBits.Administrator).toJSON());

export const machineMenu = (links: LinkedEnvironment[], picked: string | null = null): ActionRowBuilder<StringSelectMenuBuilder> => {
  const shared = (label: string): boolean => links.filter((link) => link.label === label).length > 1;
  const options = [
    { label: "All machines", value: allMachines },
    { label: "This machine", value: thisMachine, description: "where the bot runs" },
    ...links.map((link) => ({
      label: oneLine(link.label, 90) || "unnamed", value: link.environmentId,
      ...(shared(link.label) ? { description: `id ${link.environmentId.slice(0, 8)}` } : {}),
    })),
  ].slice(0, maxOptions);
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(menuId).setPlaceholder("Pick a machine")
      .addOptions(options.map((option) => ({ ...option, default: option.value === picked }))),
  );
};

const lockToOwner = async (channel: TextChannel | ForumChannel, guild: Guild, ownerId: string, botId: string): Promise<void> => {
  await channel.permissionOverwrites.set([
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    ...[ownerId, botId].map((id) => ({
      id, type: OverwriteType.Member,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AddReactions, ...(channel.type === ChannelType.GuildForum ? [PermissionFlagsBits.SendMessagesInThreads, ...(id === botId ? [PermissionFlagsBits.ManageThreads] : [])] : [])],
    })),
  ]);
};

const addTags = async (forum: ForumChannel, names: string[]): Promise<void> => {
  const missing = names.filter((name) => !forum.availableTags.some((tag) => tag.name === name));
  if (missing.length) await forum.setAvailableTags([...forum.availableTags, ...missing.map((name) => ({ name }))]);
};

export const registerSlash = async (deps: SlashDeps): Promise<void> => {
  const { gateway, store } = deps;
  const client = gateway.client;
  const register = (guild: Guild): Promise<unknown> => guild.commands.set(commands).catch((error) => deps.log(`Couldn't register commands in ${guild.name}: ${errorText(error)}`));

  const setupForum = async (interaction: ChatInputCommandInteraction, guild: Guild, picked: ForumChannel | null): Promise<string> => {
    const me = guild.members.me;
    if (!me?.permissions.has(forumPermissions)) return `assistants: not set up. i need the Manage Threads and Send Messages in Threads permissions, open this link again to give them: <${gateway.invite}>`;
    if (!picked && gateway.forumState() !== "missing") {
      picked = guild.channels.cache.get(store.get("channel.assistants")!) as ForumChannel;
    }
    if (picked && visibleToOthers(picked, deps.ownerId)) return `assistants: other people can see <#${picked.id}>, so i didn't set it up. hide it from everyone but you and me first`;
    if (picked && !picked.permissionsFor(me).has(forumPermissions)) return `assistants: not set up. i can't see, post or manage posts in <#${picked.id}>`;
    try {
      const forum = picked ?? await guild.channels.create({
        name: "assistants", type: ChannelType.GuildForum, topic: "each post is its own assistant for one job. the title is its name, the first message is the job",
        defaultAutoArchiveDuration: 10_080,
        parent: (guild.channels.cache.get(gateway.channelId("secret") ?? "") as TextChannel | undefined)?.parentId ?? null,
        permissionOverwrites: [
          { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
          { id: client.user!.id, type: OverwriteType.Member, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
        ],
      });
      if (!picked) await lockToOwner(forum, guild, deps.ownerId, client.user!.id);
      await addTags(forum, deps.leadTags());
      if (store.get("channel.assistants") !== forum.id) {
        store.set("channel.assistants", forum.id);
        store.set("channel.assistants.since", interaction.id);
      }
      await deps.forumReady();
      return `assistants: <#${forum.id}> (only you). make a post there to start one`;
    } catch (error) {
      return `assistants: that failed: ${errorText(error)}`;
    }
  };

  const setup = async (interaction: ChatInputCommandInteraction): Promise<string> => {
    const guild = interaction.guild;
    if (!guild) return "run this in your server";
    const pickedPrivate = interaction.options.getChannel("private") as TextChannel | null;
    const pickedPublic = interaction.options.getChannel("public") as TextChannel | null;
    const pickedSecret = interaction.options.getChannel("secret") as TextChannel | null;
    const final = [pickedPrivate?.id ?? gateway.channelId("private"), pickedPublic?.id ?? gateway.channelId("public"), pickedSecret?.id ?? gateway.channelId("secret")].filter(Boolean);
    if (new Set(final).size !== final.length) return "those need to be different channels";
    if (pickedSecret && visibleToOthers(pickedSecret, deps.ownerId)) return `other people can see <#${pickedSecret.id}>. hide it from everyone but you and me first, or run /setup without it and i'll make one`;
    const notes: string[] = [];
    const createHidden = async (name: string): Promise<TextChannel> => {
      const channel = await guild.channels.create({
        name, type: ChannelType.GuildText,
        permissionOverwrites: [
          { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
          { id: client.user!.id, type: OverwriteType.Member, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
        ],
      });
      await lockToOwner(channel, guild, deps.ownerId, client.user!.id);
      return channel;
    };
    if (pickedPrivate || !gateway.channelId("private")) {
      const channel = pickedPrivate ?? await createHidden("assistant");
      if (channel.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) notes.push("everyone in the server can read the private channel. only you can talk to me there");
      store.set("channel.private", channel.id);
      store.set("channel.private.seen", interaction.id);
    }
    if (pickedPublic || !gateway.channelId("public")) {
      const channel = pickedPublic ?? await guild.channels.create({ name: "ask-assistant", type: ChannelType.GuildText });
      store.set("channel.public", channel.id);
      store.set("channel.public.seen", interaction.id);
    }
    if (pickedSecret || !gateway.channelId("secret")) {
      const channel = pickedSecret ?? await createHidden("assistant-secret");
      store.set("channel.secret", channel.id);
      store.set("channel.secret.seen", interaction.id);
    }
    const pickedForum = interaction.options.getChannel("assistants") as ForumChannel | null;
    if (pickedForum || interaction.options.getBoolean("make_assistants")) notes.push(await setupForum(interaction, guild, pickedForum));
    const hidden = `the secret channel${store.get("channel.assistants") ? " and the assistants forum" : ""}`;
    const admins = guild.roles.cache.filter((role) => role.permissions.has(PermissionFlagsBits.Administrator) && !role.managed && role.id !== guild.roles.everyone.id);
    if (guild.ownerId !== deps.ownerId) notes.push(`heads up: you don't own this server, and its owner can see ${hidden}`);
    if (admins.size) notes.push(`heads up: anyone with an admin role can see ${hidden} (${admins.map((role) => role.name).join(", ")})`);
    return [`private: <#${gateway.channelId("private")}>`, `public: <#${gateway.channelId("public")}> (anyone can talk to me there, no ping needed)`, `secret: <#${gateway.channelId("secret")}> (only you)`, ...notes].join("\n");
  };

  const showMachine = async (interaction: StringSelectMenuInteraction): Promise<void> => {
    const picked = interaction.values[0] ?? allMachines;
    await interaction.update({ content: "looking...", embeds: [], components: [] });
    const [text, links] = await Promise.all([
      deps.threads(picked).catch((error) => `that failed: ${errorText(error)}`),
      deps.machines().catch(() => []),
    ]);
    const [shown = "nothing", ...rest] = chunkMarkdown(text, 4_000);
    const name = picked === allMachines ? "All machines" : picked === thisMachine ? "This machine" : links.find((link) => link.environmentId === picked)?.label ?? "That machine";
    await interaction.editReply({
      content: "",
      embeds: [{ title: oneLine(name, 100), description: shown, ...(rest.length ? { footer: { text: "cut off here. pick one machine to see more" } } : {}) }],
      components: links.length ? [machineMenu(links, picked)] : [],
      allowedMentions: { parse: [] },
    });
  };

  let suggest: ReturnType<typeof usageSuggestions> = () => [];

  const handle = async (interaction: Interaction): Promise<void> => {
    if (interaction.isAutocomplete() && interaction.commandName === "usage") {
      const choices = interaction.user.id === deps.ownerId ? suggest(interaction.options.getFocused()) : [];
      await interaction.respond(choices);
      return;
    }
    if (interaction.isStringSelectMenu() && interaction.customId === menuId) {
      if (interaction.user.id !== deps.ownerId) return void (await interaction.reply({ content: "not yours to pick", flags: MessageFlags.Ephemeral }));
      return showMachine(interaction);
    }
    if (interaction.isButton() && interaction.customId.startsWith("trust:")) {
      if (interaction.user.id !== deps.ownerId) return void (await interaction.reply({ content: "not yours to press", flags: MessageFlags.Ephemeral }));
      const [, tier, userId] = interaction.customId.split(":") as [string, Tier, string];
      const person = store.person(userId);
      if (!person || !tiers.includes(tier)) return;
      store.setTier(userId, tier);
      await interaction.update({ content: `${person.display_name} (id ${userId}) is **${tier}**`, components: [] });
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    if (interaction.user.id !== deps.ownerId) return void (await interaction.reply({ content: "only my owner can use these", flags: MessageFlags.Ephemeral }));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (interaction.commandName === "threads") {
      const links = await deps.machines().catch(() => []);
      if (links.length) return void (await interaction.editReply({ content: "which machine?", components: [machineMenu(links)] }));
    }
    if (interaction.commandName === "usage") {
      const messages = await deps.usage().then(report => {
        suggest = usageSuggestions(report);
        return usageMessages(report, Date.now(), interaction.options.getString("provider"));
      }).catch(() => null);
      if (!messages) return void (await interaction.editReply({ content: "Could not read usage limits from T3 Code." }));
      for (const [index, embeds] of messages.entries()) {
        const reply = { embeds, allowedMentions: { parse: [] } };
        if (index === 0) await interaction.editReply(reply);
        else await interaction.followUp({ ...reply, flags: MessageFlags.Ephemeral });
      }
      return;
    }
    const answer = async (): Promise<string> => {
      switch (interaction.commandName) {
        case "setup": return setup(interaction);
        case "threads": return deps.threads(thisMachine);
        case "activity": return deps.activity();
        case "watchers": return deps.watchers(interaction.options.getString("stop"));
        case "status": return deps.status();
        case "fresh":
          await deps.fresh();
          return "saving memory, then the next message starts with a clean context in the same thread";
        case "trust": {
          const user = interaction.options.getUser("user", true);
          const tier = interaction.options.getString("level", true) as Tier;
          if (user.id === deps.ownerId || user.bot) return "that one doesn't need a trust level";
          if (!store.person(user.id)) store.seePerson(user.id, user.username, user.displayName);
          store.setTier(user.id, tier);
          return `${user.displayName} is ${tier}`;
        }
        case "people":
          return store.people().map((person) => `- ${person.display_name} (${person.username}) · ${person.tier} · ${person.message_count} messages · ${ago(person.last_seen)}`).join("\n") || "nobody yet";
        default: return "no idea what that is";
      }
    };
    const chunks = chunkMarkdown(await answer().catch((error) => `that failed: ${errorText(error)}`));
    await interaction.editReply({ content: chunks[0] ?? "nothing", allowedMentions: { parse: [] } });
    for (const chunk of chunks.slice(1, 4)) await interaction.followUp({ content: chunk, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  };

  client.on(Events.InteractionCreate, (interaction) => void handle(interaction).catch((error) => deps.log(`Command failed: ${errorText(error)}`)));
  client.on(Events.GuildCreate, (guild) => void register(guild));
  await Promise.all(client.guilds.cache.map(register));
};
