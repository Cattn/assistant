# assistant

A personal assistant that lives in your Discord server and works through [T3 Code](https://t3.codes). You chat with it like a friend. It knows what your coding agents are up to, does small jobs itself, and starts a T3 Code thread for the big ones.

## Set it up

Open a thread in T3 Code, or any other coding agent on the computer the bot should run on, and paste this:

```
Set up this Discord assistant with me, step by step. Read this guide first and follow it: https://github.com/Cattn/assistant/blob/main/docs/agent-setup.md
```

It checks what's installed, takes you through the Discord part, and suggests settings based on how you use T3 Code. A T3 Code thread works best, because it can ask for the bot's token in a private input. You can also [do it by hand](#setup-by-hand).

> **Warning:** The assistant has full access to your computer. It can read, change and delete anything you can, and run any command, without asking first. It does what your Discord account says, so anyone who gets into your Discord account gets into your computer. Turn on 2FA, and keep the bot's token secret.

- It's made on Windows and also runs on Linux, with or without a screen. Nobody has tried macOS. [What's different there](docs/compatibility.md#other-systems)
- A T3 Code update can break it. [Which version it was tested with](docs/compatibility.md#t3-code-versions)

## What it's like

> **you:** the signup page is broken on phones, can you get that fixed<br>
> **assistant:** on it, started `Fix signup on phones`. i'll tell you when it's done<br>
> **assistant:** fixed, the keyboard was covering the button. want me to merge the pr?<br>
> **you:** yes. and remind me tomorrow at 9 to check the numbers

## Make it yours

Your own rules go in `OWNER.md` in the assistant's folder, `~/assistant-home`: how it should talk, what it should always or never do. Write them yourself, or just tell the assistant. Updates never touch that file. After changing it by hand, run `/fresh` so the assistant reads it.

Everything else is in `.env`, see [Settings](docs/settings.md).

## How it works

```
you ──► #private ─┐                ┌─► small job: does it itself
you ──► #secret ──┼─► main brain ──┤
you ──► #public ──┘                └─► big job: starts a T3 Code thread

others ──► #public ──► guest agent ──► answers, or passes a message on
```

- **Private** is for everyday use. The bot only listens to you there, so it's fine if a friend can read it.
- **Secret** is for things nobody else should see.
- **Public** is where other people can ask it things.
- **Assistants**, optional, is a forum where [each post is its own assistant](docs/using-it.md#assistants-for-one-job) that runs one bigger job.

The **main brain** is a normal T3 Code thread with full access to your computer. Only you can tell it what to do, and you can open the thread to see what it does.

The **guest agent** talks to everyone else. It can't see your files, your private channels or the brain's memory.

Waiting doesn't use any of your Claude usage. The brain wakes up when you write, a thread finishes, or something it watches for happens. It saves what's worth remembering to files, and gets it back whenever its context was compacted or cleared.

## Docs

- [Using it](docs/using-it.md): channels, commands, other people, watchers, limits
- [Settings](docs/settings.md): every setting, models, usage, the optional decision model, upload
- [Charts](docs/charts.md): the kinds it can draw, and how a spec looks
- [Compatibility](docs/compatibility.md): T3 Code versions, macOS and Linux
- [Setup guide for agents](docs/agent-setup.md)
- [AGENTS.md](AGENTS.md): how the code is laid out, and the rules that keep it safe

## What you can ask

- "what's everyone working on?"
- "what did i get done this week?"
- "start a thread for that bug in the shop project, and tell me when it's done"
- "tell me when the build is green"
- "show me a screenshot of the homepage"
- "make me a chart of my commits this month"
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
8. On Windows and Linux, stop it with Ctrl+C and run `npm run service:install`. From then on it runs in the background and starts when you log in. On a Linux server, also run `loginctl enable-linger`, so it doesn't need a login.

`npm run setup:suggest` prints settings that fit how you use T3 Code. It only reads counts and settings.

## Updating

Run `git pull`, `npm install` and `npm run service:restart`. If something goes wrong, look in `data/assistant.log`.

## License

[MIT](LICENSE). The font in charts is Google Sans Flex, under the [SIL Open Font License](src/charts/fonts/OFL.txt).
