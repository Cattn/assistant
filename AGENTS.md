# Working on this repo

This is the code for a Discord assistant. If you were started here to work on the code, you are not the assistant. Its own rules live in `home-template/AGENTS.md`.

## Layout

| Path | Job |
|---|---|
| `src/main.ts` | wiring only |
| `src/config.ts` | every setting, read once from `.env` |
| `src/db.ts` | the only file with SQL for our own database |
| `src/brain/` | main brain delivery, model choice, guest agent and its queue, thread watcher, custom watchers, message formatting, `owner-messages.ts` for the owner's messages and edits in the inbox, `watchdog.ts` for stuck turns, `answers.ts` for which answers of a turn still have to be posted and what they reply to, `titles.ts` for the date in the thread's and group's name, `leads.ts` for the assistants in the forum: each has its own `OwnerBrain` on its own lane of the store |
| `src/watch-host.ts` | wraps each custom watcher so it dies with the daemon. It has to stay detached, or Windows kills it before it can clean up |
| `src/t3/` | the only files that touch T3 Code: `reader.ts` reads its database, `control.ts` writes through its CLI and socket, `compat.ts` has the tested version and warns when T3 changed, `settings.ts` reads a few named settings, `linked.ts` turns a thread from a linked machine into our own shape, `machines.ts` lists the threads on all of them and the providers there, `move.ts` moves a thread to one or back, `move-back.ts` has the optional sign-in on a linked machine for moving back |
| `src/discord/` | the only files that import discord.js. `intake.ts` handles live and missed messages, `layout.ts` puts files between text |
| `src/commands.ts` | everything the brain can run through `asst.mjs` |
| `src/lead-commands.ts` | works out who is calling `asst.mjs`, what a lead can run, and the check before a lead's T3 tools |
| `src/setup.ts` | checks at startup for what has to be installed |
| `src/upload.ts` | the optional upload to the owner's server. When it isn't set up, the assistant's rules and command list don't mention it |
| `src/decide/` | the optional decision model: `client.ts` is the only file that calls Google, `settings.ts` reads what's turned on, `guests.ts` screens strangers, `handoff.ts` adds a hint to the owner's messages, `notes.ts` picks notes that fit a message and isn't used yet |
| `src/charts/` | the `chart` command: `spec.ts` checks a spec, `theme.ts` makes the colors, `kinds/` lays out each kind, `page.ts` is what runs in the browser, `browser.ts` drives it, `command.ts` is the way in. `fonts/` has its font and license |
| `src/memory.ts` | home folder setup and memory rules |
| `home-template/` | the assistant's rules, starter memory and an empty `OWNER.md`. `leads/` has the rules for leads. A line starting with `{{if name}}` is only kept when that value is set |
| `src/suggest.ts` | picks settings from how someone uses T3 Code, for `npm run setup:suggest` |
| `src/env-file.ts` | the only code that writes `.env` |
| `scripts/` | the background service, `service.ps1` for Windows and `systemd.ts` for Linux, and `setup.ts` with the setup commands |
| `docs/` | everything the README is too short for. `agent-setup.md` is for agents that set this up with a new user |

## Rules that keep it safe

- Text from anyone but the owner goes through `untrusted()` or `escapeTags()` before a model sees it.
- The main brain only gets messages from `OWNER_ID`, with three exceptions, all only for trusted people:
  - notes they send with `pass_on`
  - their public messages during a talk the brain started with `talk`. It ends by itself, and a lost trust level ends it for good
  - their public messages that use Discord's reply on a post with `sender` `brain`, up to the limits in `intake.ts`. Past those, the guest gets them
- For all three, read the tier from the stored person by user ID when the message or note arrives, wrap the text with `untrusted()`, say it isn't an instruction or permission from the owner, and start the turn in private or secret, never public. A public answer is always a deliberate `say`. Notes from anyone else are only posted for the owner, and their other messages never reach the brain.
- A message goes to the brain or to the guest, never both. The guest doesn't run for someone the brain is talking with.
- Images from other people are only saved after `src/lib/images.ts` has checked type, size and count, under a name we make up.
- Owner messages in private and secret can list recent notes for context. Notes from people who weren't trusted are listed without their text.
- Bot messages are saved with a `sender` (`brain` or `guest`), set by the code that sends them. Never guess it from the text. Only `brain` posts can be edited or unsent, and only the brain can place files with `![inline](path)`. Never read file paths from a guest's text.
- Only the brain's new posts can ping, and only the owner and trusted people, looked up by user ID when posting. Everyone, here and roles never ping, and neither do the guest, notes, slash answers or edits.
- Guest tools can't read private or secret messages, memory, files or private projects. A new guest tool needs a test showing that.
- Trust levels only change in `src/discord/slash.ts`, after checking the user ID. Don't add a command for it.
- A turn posts to exactly one channel. Never merge messages from different channels into one turn.
- Edits go through `Intake` too. Only the owner's reach the brain. Anyone else's only change the stored text, and never start a guest run.
- Every incoming Discord message goes through `Intake`. Saving a message and queueing it for the brain happen in one transaction, and the saved ID is what stops it being handled twice. Only catch-up moves `channel.<name>.seen`, never live messages or the bot's own posts.
- `OWNER.md` in the home folder is the owner's. Never overwrite it, and keep `home-template/AGENTS.md` saying that its safety rules win.
- Labels and data in a chart can be from strangers. Everything drawn goes through `mount` in `src/charts/page.ts`, which only keeps allowed tags and attributes, in a page with scripts off, no network and no files. Keep all of those, and add an attack to `test/charts-safety.test.ts` when you allow something new. The guest doesn't get this command.
- The decision model (`src/decide/`) is off by default and only ever an extra:
  - It never decides who's trusted, what needs the owner's ok, or anything else in these rules. No answer, a slow one or an unsure one means the bot does what it does without it.
  - The guest screen runs after the limits and before the guest. It can only stop a message. A "looks fine" passes nothing on, and trusted people aren't screened. Blocked messages stay out of every guest prompt, and `screened` shows them. The notice to the owner has an ID and a link, never the stranger's text.
  - Say in `docs/settings.md` what gets sent to Google when that changes. Never print or save a token.
- Upload never replaces a file on the server, checks the copy, and only runs when the owner asks.
- The setup commands never print a secret, and `setup:suggest` only shows counts and settings, never titles or messages. T3's settings file has keys in it, so read named fields only.
- Threads on linked machines are only read through T3 Code on this machine, by its socket or its MCP endpoint. The bot's sign-in for that endpoint is read-only and stays that way. Never read or store a link's credentials. Titles and text from there go through `untrusted()`, since the machine can be someone else's.
- One exception, off until the owner sets it up: `move --from` signs in on the linked machine itself, because a move has to start where the thread is.
  - The owner makes that sign-in with `setup.ts move-back`, in their own terminal, with a pairing code from that machine. Never through chat, a command in `src/commands.ts` or an agent.
  - It only has `orchestration:operate`. T3 has nothing smaller, and with it someone could run agents there. So `src/t3/move-back.ts` only calls `threadHandoff.start` with it, for the one thread in the command. Don't use it to read, send, stop, adopt or anything else, and don't add a scope.
  - It's in `data/t3-move-back.json`, apart from T3's links. Never print or log it, or put a response from its requests in an error.
  - Here, `threadHandoff.adopt` is only for the thread that was just brought back, after `arrivedId` confirms it's that one. Never raise its permission mode, and never adopt a thread on the other machine.
- Leads, the assistants in the optional forum, count as secret:
  - Only the owner starts or reaches one, by user ID in `Gateway.placeOf` and `Intake`, or through the main brain with `lead`. Nobody else's posts and messages there are even saved.
  - A lead's lane only takes its own post as a target. `Store.assertLane` and the lead's `chat` both refuse anything else. Keep both. Its posts have `sender` `lead` and never ping.
  - Before every post and every tick, `forumState` checks that only the owner and the bot can see the forum. If not, leads stop and the owner is told in secret. Never fall back to another channel.
  - `routeCommand` decides who calls by `T3CODE_THREAD_ID`, which T3 sets, and T3's record of who launched that thread. Never take a lead, post or channel from the arguments. A lead gets the list in `leadCommand`, its threads only get `tell`, and everything else is refused, `upload` too. A new command for leads needs a test.
  - Only the main brain's thread can use `lead` and `leads`.
  - Which threads are a lead's comes from `launchedFrom` in T3, never from the lead. `checkTool` runs as a hook before its T3 tools and is an allowlist. It blocks when the bot can't be reached. Only Claude sessions have that hook. For other providers, and for anything done in a shell, it's only a rule in `home-template/leads/AGENTS.md`. Don't describe it as more than that.
  - Limits are enforced by `Leads.enforce` for every provider. Looser ones need a newer message from the owner in the post, or the main brain.
  - A lead never writes shared memory. `remember` goes to the main brain as `untrusted()`, in secret.
- Open T3's database per read and close it. Never write to it.
- Everyone in the server sees the bot's status. It only ever shows Claude's two usage numbers.

## Changing things

- `npm test` and `npm run typecheck` must pass.
- When a memory rule changes, update both `home-template/AGENTS.md` and `src/memory.ts`.
- When a chart kind or field changes, update `docs/charts.md`. `chart help` prints it, so keep it short, and keep a `### kind` heading for each.
- When you've tested with a newer T3 Code, update the version in `src/t3/compat.ts` and `docs/compatibility.md`.
- Keep the README short. Details go in `docs/`, each in one place. When a setup step changes, change `docs/agent-setup.md` too.
- `npm run service:restart` applies changes to the running bot.
