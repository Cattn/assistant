# Settings

All in `.env`. Restart the bot after changing one. Anything you leave empty uses its default.

You can edit the file, or run `node scripts/setup.ts set NAME VALUE`. `npm run setup:check` shows what's set, without the token.

## You and Discord

| Setting | Default | |
|---|---|---|
| `DISCORD_TOKEN` | | the bot's token, required |
| `OWNER_ID` | | your Discord user ID, required. This account gets full access |
| `OWNER_NAME` | the owner | what the bot calls you |

## The main brain

| Setting | Default | |
|---|---|---|
| `BRAIN_DEFAULT` | `claudeAgent:claude-opus-5-6:effort=medium` | its model, see [Models](#models) |
| `BRAIN_SPARE` | | a second model for when usage runs low |
| `BRAIN_SPARE_WHEN_BEHIND` | 20 | how far Codex has to be behind pace to switch |
| `USAGE_HUB` | the first one | ID of the [usage hub](#usage-hub) |
| `BRAIN_ROTATE_HOURS` | 0 | how often its context is cleared, 0 for never, see [Context size](#context-size) |
| `BRAIN_ROTATE_IDLE_MINUTES` | 45 | how long the thread has to be quiet before that |
| `BRAIN_STUCK_MINUTES` | 45 | when a turn counts as [stuck](#stuck-turns), 0 for never |
| `DIGEST_MINUTES` | 30 | how often threads you started are summed up for it, 0 for never |

### Context size

A long context costs more with every message. T3 Code can keep it small, in its own settings. They're set for all threads, not just the brain:

- **Compact idle threads**, set to **Before the cache expires**: sums up a quiet Claude thread over 200k tokens while that's still cheap.
- **Auto-compact after**, on the Claude provider: sums it up in the middle of work once it gets that long.

After either one, the brain gets its goals, preferences and recent journal again with the next message. Messages sent while T3 compacts wait until it's done.

If you don't use those, set `BRAIN_ROTATE_HOURS` to 24. Then it saves what matters and clears its context once a day, when it's quiet.

## The guest agent

| Setting | Default | |
|---|---|---|
| `GUEST_MODEL` | `claude-opus-5-6` | its Claude model |
| `GUEST_CLAUDE_HOME` | `~/.claude` | the Claude config folder it signs in with |
| `GUEST_PER_PERSON_PER_10_MIN` | 15 | answers per person in 10 minutes |
| `GUEST_PER_HOUR` | 80 | answers per hour for everyone together |

## Assistants in the forum

| Setting | Default | |
|---|---|---|
| `LEAD_MODELS` | the models in `BRAIN_DEFAULT` and `BRAIN_SPARE` | tags for picking a model, like `opus=claudeAgent:claude-opus-5-6:effort=high,astra=codex:MODEL`. Names up to 20 characters. Run `/setup make_assistants:True` or pick the forum again in `/setup` after a change, so it gets the new tags |

A post without such a tag uses `BRAIN_DEFAULT`.

## Charts

| Setting | Default | |
|---|---|---|
| `CHART_COLOR` | `#2b7a82` | the color that [charts](charts.md) get all their colors from. A hex color, or `Maple Rose`, `Terracotta`, `Amber Gold`, `Forest Sage`, `Ocean Teal` (the default), `Cobalt Blue`, `Indigo Iris` or `Plum Violet` |

## Folders and port

| Setting | Default | |
|---|---|---|
| `HOME_DIR` | `~/assistant-home` | the brain's folder, with its memory and your `OWNER.md` |
| `LEADS_DIR` | `~/assistant-leads` | the folder for [assistants in the forum](using-it.md#assistants-for-one-job), with their rules and notes. Not inside `HOME_DIR` |
| `DATA_DIR` | `data` in this folder | the bot's database, log and local API token |
| `T3CODE_HOME` | `~/.t3` | T3 Code's data folder |
| `API_PORT` | 47830 | port for the brain's commands, only reachable from this computer |

## Models

`BRAIN_DEFAULT` and `BRAIN_SPARE` look like `provider:model:option=value`, with T3 Code's provider IDs. For Claude the option is `effort=medium`, for Codex `reasoningEffort=medium`. `npm run setup:suggest` lists what you use, already written that way.

The brain always uses `BRAIN_DEFAULT`, unless you set `BRAIN_SPARE`.

### Usage hub

The bot reads usage from the hub in T3 Code's usage settings. It goes through T3 Code, so no key is needed here. The hub is optional: without one, the bot's status stays empty, and it never switches models.

The owner-only `/usage` view reads `t3 usage limits` after asking T3 to refresh. It includes native accounts and all hubs and quota sources reported by the local server, independently of `USAGE_HUB`. The CLI cannot include separate reports from linked servers, so totals and account names can differ from a multi-machine Limits screen.

Use `/usage` for every card or type a provider name in the optional `provider` field. Names ignore case. Anthropic selects Claude, OpenAI selects Codex, and Google selects Antigravity. Only the owner gets suggestions, drawn from the last successful command for 30 minutes. You can type a name before suggestions are available.

Each numbered bar shows the balance left. The vertical line marks even spending. Pace compares spending against elapsed time for accounts with clocks, with a five percentage point margin. Ideal is what would be left now at even spending, and accounts without a clock count as they are. T3's known plan weights apply when all plans in a window are comparable. The refill is the next positive contribution to the pool. A passed reset keeps the last reading until T3 reports a new one. Readings older than three hours are marked stale. Names fall back to initials, business accounts are bold, and source errors omit raw error details.

### When Claude runs out

The bot says so once and holds new messages. T3 Code resumes the cut off turn when usage is back, so its auto-resume setting has to be on. The bot posts that reply where it belongs, then sends what was held. If T3 Code hasn't resumed 10 minutes after the reset, it sends the held messages anyway.

### Switching to the spare model

Only with `BRAIN_SPARE` set, Claude as the default and Codex as the spare. It takes over when:

- every Claude account is maxed out and a Codex one isn't, or
- Codex is at least `BRAIN_SPARE_WHEN_BEHIND` points behind pace, until that halves.

Pace is how much of the week has passed minus how much is used, averaged over the accounts.

It's checked every 10 minutes. A switch changes the model on the same thread and keeps the conversation. It waits until you've been quiet for 10 minutes, unless the current accounts are maxed out. If you pick some other model for the thread in T3 Code, it leaves that alone until the next `/fresh` or timed clear. Without data, or with data over 3 hours old, it uses the default.

## Stuck turns

If a turn shows no activity for `BRAIN_STUCK_MINUTES`, the bot stops it and has the brain check what went through and carry on. Subagents count as activity, and time asleep doesn't count. If you're waiting on it, it says so. If the same turn gets stuck again, it tells you and leaves it.

Keep it well over 10, since one command can take that long.

## Decision model

Optional, and off by default. Gemini Decision 2 is a small Google model that doesn't write text. It only answers yes or no or picks from a list, and says how sure it is. The bot can use it for two things:

- **`guests`**: checks a public message from someone who isn't trusted before the guest agent gets it. Clear attacks, tries to get private info, and spam are blocked. The sender gets a short neutral answer. You get a link to the message in secret, or in private if there's no secret channel, up to 10 an hour. Ask the assistant what was screened to see all of it from the last 30 days.
  - Later guest answers don't see blocked messages either. Text over about 24,000 characters at once is blocked without a check.
  - It's only an extra check. Some attacks get through, and the guest's other limits stay as they are. Images aren't checked.
- **`handoff`**: adds a one-line guess to your message for the assistant: quick, something for a thread that's already on it, or a longer job to hand off. The assistant can ignore it, and there's no guess when the model isn't sure. Also enables `node asst.mjs model -` so the assistant can check whether a helper brief fits Sonnet or needs Opus; any doubt or error returns Opus.

If the model is unsure, fails, or takes over 4 seconds, the bot carries on without it.

### Turning it on

You need one of these two:

- **A Google Cloud project** with billing. Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install), then run these with your project's ID:

  ```
  gcloud auth application-default login
  gcloud services enable aiplatform.googleapis.com --project my-project-123
  node scripts/setup.ts set DECISION_PROJECT my-project-123
  ```

  If it isn't your own project, your account needs the roles Agent Platform User and Service Usage Consumer on it.
- **A Gemini API key** from [Google AI Studio](https://aistudio.google.com/apikey). Put it in a text file, run this, then delete the file:

  ```
  node scripts/setup.ts secret DECISION_API_KEY FILE
  ```

Then pick what it's used for, and restart the bot:

```
node scripts/setup.ts set DECISIONS all
```

`npm run setup:check` says if something is missing or wrong. The bot also starts without it, and writes the reason in its log.

| Setting | Default | |
|---|---|---|
| `DECISIONS` | | `all`, or `guests` or `handoff`. Empty is off |
| `DECISION_PROJECT` | | the Google Cloud project ID |
| `DECISION_API_KEY` | | the Gemini API key. If both are set, the key is used |
| `DECISION_LOCATION` | `global` | `global`, `us` or `eu`, only with a project |
| `DECISION_MODEL` | `gemini-decision-2` | |

### What gets sent to Google

Only for what you turned on:

- `guests`: the text of public messages from people who aren't trusted, without their name or ID.
- `handoff`: your message, the one before it in that channel, the one you reply to, and what kinds of files are attached (not the files), plus the helper brief (up to 6,000 characters) when the assistant runs `model`. **This includes your secret channel.**

With a Cloud project, Google says it doesn't log prompts for this. With a key on the **free tier, Google uses what you send to improve its products**, so use a paid one. The model is a preview, and Google can still change it.

### What it costs

Google charges $0.10 per million input tokens, and a bit more in `us` and `eu`. A normal message is about 500 tokens, so 1,000 checks are about 5 cents. Check [Google's prices](https://cloud.google.com/vertex-ai/generative-ai/pricing), they can change.

## Upload

Off by default. With it, you can ask for a file that's too big for Discord to be copied to your own Linux server over ssh, and get a public link back. Set all three to turn it on:

| Setting | |
|---|---|
| `UPLOAD_HOST` | the server, as `user@host` or a name from your ssh config. It has to work with a key, without a password |
| `UPLOAD_DIR` | an existing folder there, as a full path like `/srv/files` |
| `UPLOAD_URL` | the web address that folder is served at |

It only runs when you ask, never replaces a file, checks that the copy matches, and leaves 5 GB free on the server. Links are public and don't expire. While it's off, the assistant doesn't know about it.
