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

## Upload

Off by default. With it, you can ask for a file that's too big for Discord to be copied to your own Linux server over ssh, and get a public link back. Set all three to turn it on:

| Setting | |
|---|---|
| `UPLOAD_HOST` | the server, as `user@host` or a name from your ssh config. It has to work with a key, without a password |
| `UPLOAD_DIR` | an existing folder there, as a full path like `/srv/files` |
| `UPLOAD_URL` | the web address that folder is served at |

It only runs when you ask, never replaces a file, checks that the copy matches, and leaves 5 GB free on the server. Links are public and don't expire. While it's off, the assistant doesn't know about it.
