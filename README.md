# assistant

A personal assistant that lives in your Discord server and works through [T3 Code](https://t3.codes). You chat with it like a friend. It knows what your coding agents are up to, does small jobs itself, and starts a T3 Code thread for the big ones.

## Set it up

Open a thread in T3 Code, or any other coding agent on the computer the bot should run on, and paste this:

```
Set up this Discord assistant with me, step by step. Read this guide first and follow it: https://github.com/Cattn/assistant/blob/main/docs/agent-setup.md
```

It checks what's installed, takes you through the Discord part, and suggests settings based on how you use T3 Code. A T3 Code thread works best, because it can ask for the bot's token in a private input. You can also [do it by hand](#setup-by-hand).

> **Warning:** The assistant has full access to your computer. It can read, change and delete anything you can, and run any command, without asking first. It does what your Discord account says, so anyone who gets into your Discord account gets into your computer. Turn on 2FA, and keep the bot's token secret.

- It's only been tested on Windows. [What to expect on macOS and Linux](docs/compatibility.md#other-systems)
- A T3 Code update can break it. [Which version it was tested with](docs/compatibility.md#t3-code-versions)

## What it's like

> **you**: the signup page is broken on phones, can you get that fixed
>
> **assistant**: on it, started `Fix signup on phones`. i'll tell you when it's done
>
> *20 minutes later*
>
> **assistant**: fixed. the keyboard was covering the button. the pr is up, want me to merge it?
>
> **you**: yes. and remind me tomorrow at 9 to check the numbers
>
> **assistant**: merged. i'll ping you at 9

## Make it yours

Your own rules go in `OWNER.md` in the assistant's folder, `~/assistant-home`: how it should talk, what it should always or never do. Write them yourself, or just tell the assistant. Updates never touch that file. After changing it by hand, run `/fresh` so the assistant reads it.

Everything else is in `.env`, see [Settings](docs/settings.md).

## Docs

- [Using it](docs/using-it.md): channels, commands, other people, watchers, limits
- [Settings](docs/settings.md): every setting, models, usage, upload
- [Compatibility](docs/compatibility.md): T3 Code versions, macOS and Linux
- [Setup guide for agents](docs/agent-setup.md)
- [AGENTS.md](AGENTS.md): how the code is laid out, and the rules that keep it safe

## How it works

Three channels, and two separate agents behind them:

```
you ───► #private ─┐
you ───► #secret ──┼─► main brain
you ───► #public ──┘   (full access)

others ► #public ────► guest agent
                       (locked down)
```

| Channel | Who it listens to | For |
|---|---|---|
| private | you | everyday use, fine for a friend to read |
| secret | you | things nobody else should see |
| public | everyone | other people can ask it things |

The **main brain** is a normal T3 Code thread, so you can open it and see what it does. Only you can tell it what to do.

The **guest agent** talks to everyone else. It has no access to your files, your private channels or the brain's memory. When someone needs you, it passes their message on.

When you ask for something:

```
      your message
           │
           ▼
       main brain
       │        │
   small job   big job
       │        │
       │        ▼
       │   T3 Code thread
       │        │
       ▼        ▼
     answer in Discord
```

It waits without using any of your Claude usage, and wakes up when you write, a thread finishes, or something it watches for happens. About once a day it saves what's worth remembering to files and starts with a clear head.

## What you can ask

- "what's everyone working on?"
- "what did i get done this week?"
- "start a thread for that bug in the shop project, and tell me when it's done"
- "tell me when the build is green"
- "show me a screenshot of the homepage"
- "from now on, keep answers to two sentences"

There's more in [Using it](docs/using-it.md): commands, reminders, other people, and what it does when it was offline.

## Setup by hand

1. Install [Node.js](https://nodejs.org) 24 or newer, [Git](https://git-scm.com), the [T3 Code](https://t3.codes/download) desktop app and [Claude Code](https://claude.com/product/claude-code). Sign in with `claude auth login`, open T3 Code once and check that a Claude thread works. For your PRs and commits, also install the [GitHub CLI](https://cli.github.com) and run `gh auth login`.
2. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications). Under **Bot**, turn on **Message Content Intent** and save. Then press **Reset Token** and copy the token.
3. In Discord's settings, turn on **Developer Mode** under **Advanced**. Then right click your own name and pick **Copy User ID**.
4. Clone this repo and run `npm install` in it. Copy `.env.example` to `.env` and fill in `DISCORD_TOKEN`, `OWNER_ID` and `OWNER_NAME`.
5. Run `npm run setup:check`. It says what's still missing.
6. Run `npm start` and open the invite link it prints. Use a server you own.
7. Run `/setup` in that server. It makes the three channels. Then say hi in the private one.
8. On Windows, stop it with Ctrl+C and run `npm run service:install`. From then on it runs in the background and starts when you log in.

`npm run setup:suggest` prints settings that fit how you use T3 Code. It only reads counts and settings.

## Updating

Run `git pull`, `npm install` and `npm run service:restart`. If something goes wrong, look in `data/assistant.log`.

## License

[MIT](LICENSE)
