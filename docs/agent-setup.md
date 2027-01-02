# Setup guide for agents

You're an agent, and your user wants this Discord assistant running on their computer. Take them from nothing to a working bot. This file is written to you.

## How to work

- One step at a time, in this order. Say what you're doing in plain words, and keep it short.
- Do what you can yourself. Only the user can do the Discord parts.
- Ask before you install anything, and before you turn on the background service.
- Ask a few questions at a time, each with your suggestion and the reason. If they don't care, keep the default and move on.
- **Never see the bot's token.** Don't ask for it in the chat, and don't open, print or search `.env`, since it's in there. If the user pastes the token in the chat anyway, have them reset it in the Developer Portal and use the new one.
- Only change settings with the commands below. They never show the token.
- Don't read the files in `data/`, except `assistant.log`.

| Command, run in the repo folder | |
|---|---|
| `node scripts/setup.ts check` | what's ready, what's missing, what's set |
| `node scripts/setup.ts suggest` | settings that fit their T3 Code use |
| `node scripts/setup.ts set NAME VALUE` | save a setting. The first one also creates `.env` |
| `node scripts/setup.ts secret NAME FILE` | save a secret from a file |

They work the same in PowerShell and bash. There's also `move-back`, for [bringing threads back](using-it.md#bringing-a-thread-back) from a linked machine. Only the user runs that one, in their own terminal.

**Picking it up again:** every step can be stopped and continued later. Find the repo folder, run `check`, and go to the first step that isn't done:

| What `check` says | Go to |
|---|---|
| there's no repo folder, or the packages aren't installed | [Step 2](#2-get-the-code) |
| Git or T3 Code is missing | [Step 3](#3-install-whats-missing) |
| `DISCORD_TOKEN` or `OWNER_ID` isn't set | [Step 4](#4-the-discord-application) |
| your own rules: not written yet | [Step 5](#5-their-choices) |
| bot: not running | [Step 6](#6-first-start) |
| bot: running | ask if the three channels exist and if it answered them, then [Step 7](#7-invite-it-and-make-the-channels) or [Step 9](#9-keep-it-running) |

## 1. Say what it is

Before anything else, tell the user this in your own words:

- It's a bot in their Discord server. Behind it is an agent in T3 Code with **full access to this computer**. It can read, change and delete anything they can, and run any command, without asking first.
- It does what their Discord account says. Whoever gets into that account gets into this computer, so they need 2FA on it.
- Other people can only talk to a separate, locked down agent, in one public channel. That uses the user's Claude usage too.
- It's made on Windows and also runs on Linux. Nobody has tried macOS. A T3 Code update can break it.

Ask if they want to go on, on this computer. Don't take silence as a yes.

## 2. Get the code

Check `git --version` and `node --version`. Git has to be there, and Node has to be 24 or newer. If not, do those two from [Step 3](#3-install-whats-missing) first.

Ask where the folder should go, and suggest `assistant` in their home folder. It has to stay there, because the bot runs from it. Don't put it inside another project.

```
git clone https://github.com/Cattn/assistant.git
```

Go into the folder and run `npm install`. If you're already in a clone of this repo, use that one.

## 3. Install what's missing

Run `node scripts/setup.ts check`. It exits with 1 while something is missing, that's normal. The token and user ID come later, so skip those for now. Tell the user what's missing and what it's for, then offer to install it.

| | Windows | macOS |
|---|---|---|
| Node.js 24 or newer | `winget install OpenJS.NodeJS.LTS` | `brew install node` |
| Git | `winget install Git.Git` | `brew install git` |
| T3 Code desktop app | [t3.codes/download](https://t3.codes/download) | [t3.codes/download](https://t3.codes/download) |
| Claude Code | `winget install Anthropic.ClaudeCode` | see [its page](https://claude.com/product/claude-code) |
| GitHub CLI, optional | `winget install GitHub.cli` | `brew install gh` |

On Linux, use the package manager, but check that it has Node 24. T3 Code doesn't need its desktop app there, a running T3 Code server is enough. On NixOS, read [its notes](compatibility.md#nixos) first, and let the user change their own system config. A new program is often only found in a new terminal. If it still isn't found there, the app you run in has to be restarted too. Tell the user they can give you the same prompt afterwards.

Then the sign-ins. The user does these, since they open a browser:

- `claude auth login`, needed by the guest agent. `claude auth status` shows if it's done.
- `gh auth login`, only for showing their PRs and commits.
- T3 Code: they open it once, and check that a Claude thread there gets an answer.

Run `check` again. If it says T3 Code is a different version than the tested one, tell the user and go on. If it says the database layout changed, stop: this bot needs an update for their T3 Code. [Which version it was tested with](compatibility.md#t3-code-versions)

## 4. The Discord application

Give the user these steps, a few at a time:

1. They need a Discord server they own. If they have none: the **+** in Discord's server list, then **Create My Own**. A server owner and admins can see every channel, so someone else's server isn't a good place.
2. Open the [Discord Developer Portal](https://discord.com/developers/applications) and press **New Application**. The name they pick is the bot's name.
3. On the **Bot** page, turn on **Message Content Intent** and save the changes. Without it, the bot can't read messages.
4. On the same page, press **Reset Token** and copy the token. It's only shown once. **Not in the chat**, see below.
5. In Discord's settings, turn on **Developer Mode** under **Advanced**. Then right click their own name anywhere and pick **Copy User ID**. This one isn't secret, they can send it to you.

### The token

**If you have T3 Code's `request_secret` tool**, use it. It shows the user a private input, and gives you the path of a file with the value. Call it with:

- `label`: `Discord bot token`
- `reason`: `The bot logs in to Discord with it. It goes into .env on this computer.`
- `url`: `https://discord.com/developers/applications`
- `delivery`: `file`

Then save it, with the path you got. This line works in PowerShell and bash:

```
node scripts/setup.ts secret DISCORD_TOKEN "PATH_YOU_GOT"
```

Never read that file any other way. The command checks that it looks like a bot token, and only says that it's saved. If it's refused, ask for it again with the tool.

**If you don't have that tool**, the user puts it in `.env` themselves. Run the `set` command for `OWNER_ID` below first, so the file exists. Then have them open `.env` in the repo folder in a text editor, paste the token right after `DISCORD_TOKEN=`, and save.

### Their user ID

```
node scripts/setup.ts set OWNER_ID 123456789012345678
```

Double check with them that it's their own ID. That account gets full access.

Run `check`. Both have to be gone from the missing list.

## 5. Their choices

Ask if you may look at how they use T3 Code, to suggest settings. Say what that means: it's read-only, and you see counts and settings, like which models they use, how much, and how many threads run at once. Not what's in their threads, and no titles. If yes:

```
node scripts/setup.ts suggest
```

If no, or if T3 Code is new, suggest the defaults from [Settings](settings.md). Every setting is explained there.

The suggestions are a starting point. Change them when you know better, for example when the user says that saving usage matters most. Save each answer with `set`. For one that stays at its default, do nothing.

### First: who it is to them

- **What should it call you?** That's `OWNER_NAME`.
- **How should it talk?** By default it's like a chill friend: short, plain, lowercase. Ask for changes, like more formal, another language, or longer explanations.
- **Anything it should always or never do?** Give examples: always use worktrees, never message before 9, ask before spending money.

The last two go in `OWNER.md`. `check` shows the path under "your own rules". Create the folder if it isn't there yet. If the file already has rules in it, add to them. Write short, plain rules, and show the user the text:

```
# my rules

- answer in full sentences with normal capitalization
- always use a worktree for work in the shop project
```

If they want nothing special, write `# my rules` and `none yet`. Its safety rules always win over this file, so don't try to loosen them here. One exception: if the user wants it, a rule can say that it doesn't have to ask before opening pull requests in their own repos, pushing to those or starting dev servers.

### Second: models and usage

- **`BRAIN_DEFAULT`**, the main brain's model and effort. It answers every message, so it should be good but not slow.
- **`GUEST_MODEL` and `GUEST_PER_HOUR`**, for other people. Ask how many people are in the server. With only the user in there, the defaults are fine.
- **`BRAIN_SPARE`**, only if `suggest` fills it in.

If the brain uses another provider than `claudeAgent`, check that the guest is signed in too: it uses the folder in `GUEST_CLAUDE_HOME`, by default `~/.claude`.

### Third: the rest

Say that these have good defaults, and ask if they want to go through them or skip them:

- **`BRAIN_ROTATE_HOURS`**: how often it clears its context, after saving what matters. Off by default, because T3 Code can keep it small by itself, see [Context size](settings.md#context-size). Use 24 if they don't want to turn that on.
- **`DIGEST_MINUTES`**: how often it looks at the threads they started themselves.
- **`USAGE_HUB`**: only if they have more than one.
- **[Decision model](settings.md#decision-model)**: only if they have a Google Cloud project with billing or a paid Gemini API key. It screens strangers' messages and gives the assistant hints about which jobs to hand off. The steps are in the link. Tell them [what gets sent to Google](settings.md#what-gets-sent-to-google) before they say yes. An API key goes the same way as the bot's token, with `secret DECISION_API_KEY`, never in the chat.
- **[Upload](settings.md#upload)**: only if they have their own Linux server with a website, and want links to big files.

Run `check` at the end, and show them what's set.

## 6. First start

This is where it gets full access. Remind them in one sentence, and only go on after a clear yes to that.

**On Windows and Linux**, start it in the background, so it doesn't stop when your session ends:

```
npm run service:start
```

It prints the last lines of the log. **On macOS**, the user runs `npm start` in their own terminal and leaves it open.

Then look at the end of `data/assistant.log`. `Logged in as ...` means it works. If there's something else, see [When something fails](#when-something-fails).

## 7. Invite it and make the channels

1. The log has a line with `Not in a server yet. Invite:` and a link. Give the user the link. They pick their server and keep all the permissions on.
2. In that server, they type `/setup` and send it. If Discord doesn't show the command, they restart Discord and try again.
3. It makes a private, a public and a secret channel, and answers with links to them. They can also pick channels they already have, with the options of `/setup`.
4. Have them read that answer. It warns them if someone else can see the secret channel.
5. Optional, and fine to leave for later: a forum for [bigger jobs](using-it.md#assistants-for-one-job), with `/setup make_assistants:True`.

## 8. Say hi

The user writes something in the private channel, like "hey, what can you do?". The first answer can take a minute or two, because it starts its T3 thread. In T3 Code they now see a project called `Assistant`, with a thread that has today's date in its name. They can look at it, but shouldn't delete it.

Then two quick checks:

- `/status` in Discord shows the session and its model.
- If someone else is in the server, have them write in the public channel. The guest agent should answer.

## 9. Keep it running

**On Windows and Linux**, ask if it should start by itself when they log in. If yes:

```
npm run service:install
```

It restarts the bot. If Windows says access is denied, have the user run it once in a terminal opened as administrator. If they don't want it, they run `npm run service:start` after each reboot.

On Linux, it stops when they log out. If it says so, ask if it should stay on, and run `loginctl enable-linger` if yes.

**On macOS**, there's no ready-made service. `npm start` has to stay open, or they set up launchd themselves.

Last, tell them:

- T3 Code has to be running for the bot to answer. Otherwise messages wait.
- They can just tell the bot how it should behave. It writes that in `OWNER.md`.
- After changing a setting: `npm run service:restart`.
- To update: `git pull`, `npm install`, `npm run service:restart`.
- [Using it](using-it.md) has everything it can do.

## When something fails

Look at the end of `data/assistant.log`, and run `check`. Fix the cause, then start it again with the command from [Step 6](#6-first-start).

| What you see | What to do |
|---|---|
| `Discord rejected DISCORD_TOKEN` | the token is wrong or was reset. Do [the token part](#the-token) again |
| `Turn on Message Content Intent` | that's [Step 4](#4-the-discord-application), point 3. They have to save the changes |
| `Another copy of the assistant is already running` | it's already on. On Windows and Linux, `npm run service:stop` stops it |
| `Couldn't open the local API` | something else uses the port. Set `API_PORT` to another number, like 47831 |
| `T3 Code's command isn't at ...` | open the T3 Code desktop app once. In its settings, **About** has the `t3` command. On Linux, having `t3` on `PATH` is enough |
| `T3 Code changed its database layout` | the bot doesn't work with this T3 Code version yet |
| `Couldn't log in to Discord` | usually no internet. The background service tries again every 15 seconds |
| `Brain delivery failed: ...` | T3 Code is closed, or doesn't have the provider in `BRAIN_DEFAULT`. `check` tells you which |
| the bot is online but doesn't answer | `/setup` hasn't been run, the message was in another channel, or `OWNER_ID` isn't their ID |
| the guest reacts with ⚠️ | run `claude auth status`. The guest signs in with `GUEST_CLAUDE_HOME` |
| `running scripts is disabled` in PowerShell | use `npm.cmd` instead of `npm` |

If you can't fix it, tell the user what you saw and what you tried. Don't change the code to get around a check, and don't delete `data/` or the assistant's folder. Its memory is in there.
