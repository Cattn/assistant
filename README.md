# assistant

A Discord bot that sits on top of T3 Code. You talk to it like a friend, it knows what's going on across your projects, does small jobs itself, and starts T3 threads for the bigger ones.

> **Warning:** The main brain has full access to your computer. It can read, change and delete anything you can, and run any command, without asking first. It does what your Discord account tells it, so anyone who gets into that account gets into your computer. Turn on 2FA, keep the bot token secret, and don't run this on a machine where that isn't okay.

It's made and used on Windows. It has never been run on macOS or Linux, see [Other systems](#other-systems). It also depends on T3 Code internals, see [T3 Code versions](#t3-code-versions).

## How it fits together

```
you ──────► #private ─┐
you ──────► #secret ──┤
you ──────► #public ──┤► daemon ──► main brain (a T3 thread, full access)
others ───► #public ──┘    │         ▲ trusted people, only in a talk or a reply to it
                           └──────► guest agent (one per question, locked down)
```

- **Daemon** (`src/main.ts`): the only long-running process. It holds the Discord connection, pushes messages into T3, watches threads, fires reminders and posts replies. The brain never polls.
- **Main brain**: one T3 thread in full access mode, in its own project (`~/assistant-home`). It only gets messages from your user ID, plus three things from trusted people: notes they ask the guest agent to pass on, their public messages while the brain is talking with them, and their replies to its public posts. Its last message each turn is posted to Discord.
- **Guest agent**: answers everyone else, unless the brain has taken over the conversation. It has no shell, files, web or T3, only the few tools in `src/brain/guest.ts`, and the run is aborted if anything else shows up. It never sees private messages or memory. It does see the public channel, including what the main brain posts there.

The brain stays in the same T3 thread. About once a day, and on `/fresh`, it saves anything worth keeping and clears its context in place.

## Setup

Install these first:

- [Node.js](https://nodejs.org) 24 or newer, and [Git](https://git-scm.com).
- The [T3 Code](https://t3.codes/download) desktop app. Open it once, so it creates `~/.t3` and the `t3` command in there. It has to be running for the bot to answer.
- [Claude Code](https://claude.com/product/claude-code), signed in with `claude auth login`. Check in T3 Code that a Claude thread works. The guest agent uses the same sign-in.
- The [GitHub CLI](https://cli.github.com), signed in with `gh auth login`. Optional, but without it the bot can't see your PRs and pushed commits.

Then:

1. Create an application at the [Discord Developer Portal](https://discord.com/developers/applications). Under **Bot**, turn on **Message Content Intent**, then press **Reset Token** and copy the token.
2. Get your Discord user ID: in Discord's settings, turn on **Developer Mode** under **Advanced**. Then right click your own name and pick **Copy User ID**.
3. In this folder, run `npm install`, copy `.env.example` to `.env`, and set `DISCORD_TOKEN`, `OWNER_ID` and `OWNER_NAME`. The rest can stay as it is.
4. `npm start`. If something is missing, it says what. If the bot isn't in a server yet, it prints an invite link. Use a server you own.
5. Run `/setup` in your server. It creates all three channels, or pass existing ones.
6. Write something in the private channel. The first answer takes a bit longer, since it starts the T3 thread.
7. On Windows, stop it with Ctrl+C and run `npm run service:install` to run it hidden and start it at logon. `service:start`, `service:stop`, `service:restart`, `service:status` and `service:uninstall` do what they say. Without the install, `service:start` still runs it in the background, but not after a reboot.

The log is in `data/assistant.log`.

To update, run `git pull`, `npm install` and `npm run service:restart`.

## Your own rules

`~/assistant-home/OWNER.md` is for your own rules: how it should talk, what it should always or never do. Write them yourself or ask the bot to. The file is never overwritten, and the bot gets it every time its context is cleared, so run `/fresh` after changing it by hand.

Don't edit `home-template/AGENTS.md` for that. Those are the shipped rules, and they change with updates. Their safety rules win over yours, though yours can be stricter.

## Using it

| Channel | Who can talk | For |
|---|---|---|
| private | you | normal use, fine for a friend to read |
| public | everyone | other people ask it things |
| secret | you | things nobody else should see |

The brain decides what belongs in secret, then links to it from wherever you asked. Messages passed on from other people and trust requests go there too. It won't post there if anyone else has been given access, though server admins and the server owner can always see it.

Just talk to it, no ping needed in any channel. It waits 3 seconds after your last message, longer while you're still typing there but at most 20, so a few messages in a row get one answer. That goes for everyone in public too: every message there is for the bot, unless it starts with `//`, which the bot never sees. Edit a message and it goes by the new text, for up to 6 hours after you sent it. Edit it to start with `//` to take it back, or remove the `//` to send it after all. Send images, videos, files and links. It sees your reactions on its messages, and it can edit or delete its own posts. Files go under the text, or between it when that reads better.

| Command | |
|---|---|
| `/threads` | needs you, working, inactive, recently settled |
| `/activity` | recent commits and PRs |
| `/usage` | Claude and Codex usage and pace |
| `/watchers` | what it's watching for, and its reminders. `stop` ends one, or `all` |
| `/trust` `/people` | who's trusted, who it knows |
| `/fresh` | save memory and clear the thread's context |
| `/status` `/setup` | |

Only you can use these.

The bot's status shows how much of Claude's session and weekly usage is left, averaged over the accounts on the usage hub that still have usage left, or all of them when none do. It updates every 5 minutes. While T3 Code is closed it keeps the last numbers, and it's empty when there's no data from the last 3 hours. Everyone in the server can see it.

## People

Everyone is tracked by user ID, with past names and notes. Levels are `known` (default), `trusted` (can also see what's happening in your public projects, and messages they pass on reach the main brain) and `blocked` (ignored). The bot can suggest trusting someone, but only your button press or `/trust` changes it.

When someone asks the guest agent to pass a message on, it's posted in secret, or private if there's no secret channel. If they're trusted, the brain gets it too. It can answer in public from things that are already public, and asks you before using anything private or running anything. You can just say "answer it" in secret or private, no Discord reply needed.

Passing on is limited per hour: 20 notes per trusted person and 40 for all of them, 3 per person and 10 in total for everyone else. Someone who runs out is told once, then gets a ⏳ instead of a guest run for up to 10 minutes.

The brain can take over the public conversation with one trusted person for a while (`talk`, 15 minutes by default, 4 hours at most, 100 messages). Their messages then go to the brain and the guest stays quiet for them. A trusted person can also reach it by using Discord's reply on one of its posts, up to 12 times an hour and 40 a day. Either way the brain's own notes go to secret or private, and it answers in public on purpose. Blocking or untrusting someone ends it right away. `/status` shows who it's talking with.

Images that trusted people send this way are saved in the inbox: png, jpeg, gif or webp, up to 8 MB each and 4 per message. The brain can also fetch images from any earlier message, up to 10 at once.

## Reports from other threads

The brain watches threads it starts, so it hears when they finish, fail or need input, whatever mode they're in. Any other agent can report in with:

```
node src/cli.ts tell "the deploy is done"
node src/cli.ts tell --channel secret "the audit is done"
```

Threads you start yourself are batched into a digest every 30 minutes, and the brain usually keeps quiet about them. Set `DIGEST_MINUTES=0` to turn that off.

## Watchers

Ask it to watch, wait for or check on something, and the brain writes a small script in `~/assistant-home/watchers`. The daemon runs it, either every so often or as one long-running process, and wakes the brain only when the script prints something. Waiting uses no model usage.

Each one ends after 7 days unless told otherwise. One that fails 3 times in a row or wakes the brain 12 times in an hour gets paused. The scripts run as you, with full access, like the brain itself.

## Settings

All in `.env`. Restart the bot after changing one.

| Setting | Default | |
|---|---|---|
| `DISCORD_TOKEN` | | the bot's token, required |
| `OWNER_ID` | | your Discord user ID, required. This account gets full access |
| `OWNER_NAME` | the owner | what the bot calls you |
| `HOME_DIR` | `~/assistant-home` | the brain's folder, with its memory and your `OWNER.md` |
| `DATA_DIR` | `data` in this folder | the bot's database, log and local API token |
| `T3CODE_HOME` | `~/.t3` | T3 Code's data folder |
| `API_PORT` | 47830 | local port for the brain's commands, only reachable from this computer |
| `BRAIN_DEFAULT` | `claudeAgent:claude-opus-5-6:effort=medium` | the brain's model, see [below](#which-model-the-brain-uses) |
| `BRAIN_SPARE` | | a second model for when usage runs low |
| `BRAIN_SPARE_WHEN_BEHIND` | 20 | how far Codex has to be behind pace to switch |
| `USAGE_HUB` | the first one | ID of the usage hub in T3 Code |
| `BRAIN_ROTATE_HOURS` | 24 | how often the brain's context is cleared, 0 for never |
| `BRAIN_ROTATE_IDLE_MINUTES` | 45 | how long the thread has to be quiet before that |
| `BRAIN_STUCK_MINUTES` | 45 | when a turn counts as stuck, 0 for never |
| `GUEST_MODEL` | `claude-opus-5-6` | the guest agent's Claude model |
| `GUEST_CLAUDE_HOME` | `~/.claude` | the Claude config folder the guest signs in with |
| `GUEST_PER_PERSON_PER_10_MIN` | 15 | guest answers per person in 10 minutes |
| `GUEST_PER_HOUR` | 80 | guest answers per hour for everyone together |
| `DIGEST_MINUTES` | 30 | how often threads you started are summed up for the brain, 0 for never |
| `UPLOAD_HOST` `UPLOAD_DIR` `UPLOAD_URL` | | see [Upload](#upload) |

### Upload

Off by default. It lets you ask for a file that's too big for Discord to be copied to your own Linux server over ssh, and get a public link back. Set all three to turn it on:

- `UPLOAD_HOST`: the server, as `user@host` or a name from your ssh config. It has to work with a key, without a password prompt.
- `UPLOAD_DIR`: an existing folder there, as a full path like `/srv/files`.
- `UPLOAD_URL`: the web address that folder is served at.

It only runs when you ask, never replaces a file, checks that the copy matches, and leaves 5 GB free on the server. Links are public and don't expire. When it's off, the assistant doesn't know about it.

### Stuck turns

If a turn shows no activity in T3 for 45 minutes, counting subagents but not time asleep, the bot stops it and has the brain check what went through and carry on. If you're waiting on it, it says so. If the same turn gets stuck again, it tells you and leaves it. `BRAIN_STUCK_MINUTES` changes the limit, and 0 turns it off. Keep it well over 10, since one command can take that long.

### Which model the brain uses

Always `BRAIN_DEFAULT`, unless you set `BRAIN_SPARE`. That one is empty by default, which turns switching off. Both are `provider:model:option=value`, using T3's provider IDs.

When Claude runs out of usage, the bot says so once and holds new messages. T3 resumes the cut off turn when usage is back (its auto-resume setting has to be on), and the bot posts that reply where it belongs, then sends what was held. If T3 hasn't resumed 10 minutes after the reset, it sends the held messages anyway.

The rest only applies with a spare model set.

Usage comes from the hub set up in T3 Code's usage settings (`USAGE_HUB` is its ID), read through T3 so no key is needed here. Pace is how much of the week has passed minus how much is used, averaged over the pool's accounts. The spare model takes over when:

- Codex is at least `BRAIN_SPARE_WHEN_BEHIND` points behind pace (20 by default), until that halves, or
- every Claude account is maxed out and a Codex one isn't.

It's checked every 10 minutes. A switch changes the model on the existing thread and keeps the conversation. It waits until you've been quiet for 10 minutes, unless the current pool is maxed out. If you pick some other model for the thread in T3, it leaves that alone until the next daily refresh. No data or data over 3 hours old means the default.

## Good to know

- The private channel can be visible to others. The bot ignores everyone but you there, and only you can press its buttons. Its rules assume whoever can read it is a friend, so say it in `OWNER.md` if that isn't true.
- After a sleep, restart or lost connection, it checks all three channels for what it missed. Your messages in one channel become one turn with one reply. Messages a trusted person sent during a talk still reach the brain, even if the talk ended meanwhile. Other people get at most one combined reply each, covering their last 5 messages from the past 6 hours, for the 5 people who wrote most recently. Older ones are saved but not answered.
- T3 Code has to be running. If it isn't, messages wait and get delivered when it's back.

## T3 Code versions

Tested with T3 Code `0.1.18-nightly.20261226.6805`. The bot reads T3's internal database (read-only) and uses internal calls that aren't meant for others, so any T3 update can break it. When the running version or the database layout is different, the log says so. A different version often still works.

## Other systems

Only Windows has been tested. These parts don't work anywhere else and say so:

- the `service:` commands. Use `npm start`, or your own systemd or launchd service.
- `shot screen` and `record`, which capture the screen.

The rest might work on macOS and Linux, but nobody has tried it.

## License

[MIT](LICENSE)
