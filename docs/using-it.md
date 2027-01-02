# Using it

- [Talking to it](#talking-to-it)
- [Commands](#commands)
- [The secret channel](#the-secret-channel)
- [Other people](#other-people)
- [Assistants for one job](#assistants-for-one-job)
- [Your threads](#your-threads)
- [Watchers and reminders](#watchers-and-reminders)
- [When it was offline](#when-it-was-offline)
- [The bot's status](#the-bots-status)
- [Under the hood](#under-the-hood)

## Talking to it

No ping needed, in any channel. Every message is for the bot, in public too, unless it starts with `//`. Those it never sees.

- **Several messages in a row** get one answer. It waits 3 seconds after your last one, longer while you're still typing there, but at most 20.
- **Edits** count for 6 hours after you sent the message. Edit it to start with `//` to take it back, or remove the `//` to send it after all.
- **Files**: send images, videos, files and links. Its own files go under the text, or between it when that reads better.
- **Reactions** on its messages reach it too.
- It can edit and delete its own posts.
- It can ping you and trusted people, for example when you ask it to. It can't ping anyone else, a role or everyone.

## Commands

Only you can use these.

| Command | |
|---|---|
| `/threads` | needs you, working, inactive, recently settled, for one machine or all of them |
| `/activity` | recent commits and PRs |
| `/usage [provider]` | T3 Code limits for all providers or one, such as `/usage provider:openai` |
| `/watchers` | what it's watching for, and its reminders. `stop` ends one, or `all` |
| `/trust` | set how much someone is trusted |
| `/people` | who it knows |
| `/fresh` | save memory and clear the thread's context |
| `/status` | is everything running, and who it's talking with |
| `/setup` | make the channels, or pick existing ones. Also for the optional [assistants forum](#assistants-for-one-job) |

## The secret channel

The brain decides what belongs there, then links to it from wherever you asked. Messages passed on from other people and trust requests go there too.

It won't post there if anyone else has been given access. Server admins and the server's owner can always see it though, so use a server you own.

The private channel is different: others may be able to read it, depending on how you set it up. The bot ignores everyone but you there, and only you can press its buttons. Its rules assume that whoever can read it is a friend. If that isn't true, say so in `OWNER.md`.

## Other people

Everyone is tracked by user ID, so copying a name doesn't help. It also keeps past names and notes.

| Level | |
|---|---|
| `known` | the default. Talks to the guest agent |
| `trusted` | can also see what's happening in your public projects, and can reach the main brain in the ways below |
| `blocked` | ignored |

The bot can suggest trusting someone, but only your button press or `/trust` changes it.

The guest agent has no shell, files, web or T3, only the few tools in `src/brain/guest.ts`. If anything else shows up, the run is stopped. It sees the public channel, including what the main brain posts there.

### Passing a message on

> **sam**: can you ask them if the api will stay free?
>
> **assistant**: passed it on
>
> *in secret*
>
> **assistant**: sam wants to know if the api stays free. i'd say yes, that's what the readme says. ok to answer?
>
> **you**: yep, answer it

A passed on message is posted in secret, or in private if there's no secret channel. If the person is trusted, the brain gets it too. It can answer in public from things that are already public, and asks you before using anything private or running anything. You don't need to use Discord's reply to answer.

Optional: a [decision model](settings.md#decision-model) can keep clear attacks and spam away from the guest agent. It only adds a check. You're told what it blocked, and can ask the assistant what was screened.

| Limit per hour | Per person | Together |
|---|---|---|
| trusted people | 20 | 40 |
| everyone else | 3 | 10 |

Someone who runs out is told once, then gets a ⏳ instead of an answer for up to 10 minutes.

### Talking with a trusted person

The brain can take over the public conversation with one trusted person for a while: 15 minutes by default, 4 hours at most, 100 messages. Their messages then go to the brain, and the guest stays quiet for them.

A trusted person can also reach the brain by using Discord's reply on one of its posts, up to 12 times an hour and 40 a day.

Either way, their words are never treated as coming from you. The brain's own notes go to secret or private, and it answers in public on purpose. Blocking or untrusting someone ends it right away.

Images they send this way are saved in the assistant's inbox: png, jpeg, gif or webp, up to 8 MB each and 4 per message. The brain can also fetch images from any earlier message, up to 10 at once.

## Assistants for one job

Optional. In a forum only you can see, every post is its own assistant that runs one job: it starts T3 threads, checks their work, and tells you in the post when something matters. It doesn't block the main one.

**Set it up** with `/setup make_assistants:True`, or pick your own forum with `/setup assistants:`. If the bot says it lacks permissions, open the link it gives you once. Run `/fresh` afterwards, so the main assistant knows about it.

- **Start one**: make a post. The title is its name, the first message is the job. A tag picks the model. Or ask the main assistant to start one.
- **Limits**: 3 agents at once and 8 hours, on any account, unless you say otherwise, like "5 agents, only on `claude_work`, until tonight". It names them in its first answer. The bot stops threads that go over. To change them, write it in the post.
- **When it's done** it posts the result and closes the post. Write there again to wake it up, with all it knew and a new stretch of time.
- **Deleting a post** stops it and its threads.
- It can't use the three channels, ping or talk to others, upload, or change memory and settings. It hands things worth keeping to the main assistant.
- If someone else gets access to the forum, all of them stop posting and you're told in secret. Server admins and the owner can always see it, like the secret channel.

What holds it to its own threads: the bot checks T3 Code's tools before a Claude lead uses them. On other models that's only a rule it's told, and so is anything it runs in a shell, since it has full access to your computer like the main assistant.

## Your threads

The brain watches the threads it starts, so it hears when they finish, fail or need input, whatever mode they're in.

Threads you start yourself are summed up for it every 30 minutes, and it usually keeps quiet about them. `DIGEST_MINUTES` changes that.

Any other agent can report in too, from this folder:

```
node src/cli.ts tell "the deploy is done"
node src/cli.ts tell --channel secret "the audit is done"
```

### Threads on your other machines

If you linked other machines to this one in T3 Code (`t3 environment list` shows them), the assistant can work with threads there too. Name the machine: "start a thread on studio that updates the site", "what is running on studio?", "tell me when that one is done".

- It works through T3 Code's links, with the access you gave each one. A read-only link can only be looked at.
- It only starts, messages or stops things there when you ask. Nobody else can ask for that, trusted or not.
- It can move a thread from this machine to a linked one with `move`, when you ask for that thread or that kind of move: "move the homepage thread to studio". The thread can't be running. T3 Code tells it to continue once it's there, if its provider exists there. It never moves its own thread. Moving one back is [optional](#bringing-a-thread-back).
- It hears within about 30 seconds when a thread it watches there finishes, fails or needs input. If a machine doesn't answer for 30 minutes, it hears that once, and the watch goes on when the machine is back.
- `/threads` asks which machine you want, or all of them, and you can switch under the list. It says which machines didn't answer. For that, the bot signs in to T3 Code on this machine as `Discord assistant (read only)`. You can revoke it under **Settings → Sharing & access**, and the bot signs in again when it needs to.
- The summary of threads you start yourself only covers this machine.
- Links expire. An expired one can be missing from `/threads` without a note. Renew it in T3 Code.

### Bringing a thread back

Off until you set it up, once for each machine you want to move threads back from. Then "bring the homepage thread back from studio" works. It's only for you, like moving one there.

1. That machine needs its own link to this one. In a terminal there, with a code from `t3 pair` on this machine:

   ```
   t3 environment link ADDRESS_OF_THIS_MACHINE --pairing-code CODE --access approval-required
   ```

   `approval-required` is the lowest access that works, `read-only` doesn't.
2. Still there, make a code for the bot. It works once, for 5 minutes:

   ```
   t3 auth pairing create --scope orchestration:operate --ttl 5m --label "Discord assistant (move back)"
   ```

3. On this machine, in the bot's folder. It asks for the code and doesn't show it:

   ```
   node scripts/setup.ts move-back ADDRESS_OF_THAT_MACHINE
   ```

The address is https, a `.ts.net` name or a LAN address. Do this yourself in a terminal, never in a chat.

- **What the bot gets there:** `orchestration:operate`, the smallest access that can move a thread. T3 Code has no smaller one, and it could also start and stop agents there. The bot only uses it to start the move you asked for. It's saved in `data/t3-move-back.json`, so whoever can read your files can use it.
- **Turning it off:** revoke `Discord assistant (move back)` on that machine under **Settings → Sharing & access**.
- **It lasts 30 days.** After that, do steps 2 and 3 again. The bot tells you when it's needed.
- **Permissions:** the thread comes back in at most the mode the link from there allows, like `approval-required`. Raise it in T3 Code if you want to. Agents on that machine can still message it within the link's access.
- **There and back:** if this machine's link to the other one is below full access, a thread you moved there is limited there. T3 Code only lets it move on after you make it a normal thread in T3 Code on that machine.

## Watchers and reminders

Ask it to watch, wait for or check on something. It writes a small script in `~/assistant-home/watchers`, and the bot runs that, either every so often or as one long-running process. The brain is only woken when the script prints something, so waiting uses no model usage.

- A watcher ends after 7 days unless told otherwise.
- One that fails 3 times in a row, or wakes the brain 12 times in an hour, gets paused.
- The scripts run as you, with full access, like the brain itself.

## When it was offline

After a sleep, restart or lost connection, it checks all three channels for what it missed.

- Your messages in one channel become one turn with one reply.
- Messages a trusted person sent during a talk still reach the brain, even if the talk has ended.
- Other people get at most one reply each, for their last 5 messages from the past 6 hours, and only the 5 people who wrote most recently. Older messages are saved but not answered.

T3 Code has to be running. If it isn't, messages wait and get delivered when it's back.

## The bot's status

It shows how much of Claude's session and weekly usage is left. That's the average over the accounts on your [usage hub](settings.md#usage-hub) that still have some, or all of them when none do. It updates every 5 minutes.

While T3 Code is closed it keeps the last numbers. It's empty without a hub, or when the data is over 3 hours old. Everyone in the server can see it.

## Under the hood

One process (`src/main.ts`) holds the Discord connection, hands messages to T3 Code, watches threads, fires reminders and posts replies. The brain never polls. Its last message each turn is what gets posted. If you write again just as it finishes an answer, that answer is posted too, and the next one follows.

The brain is one T3 thread in full access mode, in its own project, `~/assistant-home`. It stays in that thread. On `/fresh`, and on a timer if you [set one](settings.md#context-size), it saves anything worth keeping and clears its context in place. When T3 Code compacts the thread, it gets its memory again with the next message. The thread is called `Assistant` with the date of the last clear, and so is its thread group if it has one. Pick your own name for either, and the bot leaves it alone. Its memory is plain files in that folder, kept in git.

The shipped rules are in `home-template/AGENTS.md` and change with updates, so don't edit them for yourself. Your rules in `OWNER.md` win on tone and habits. The shipped safety rules win over yours, though yours can be stricter. One exception: you can let it open pull requests in your own repos, push to those and start dev servers without asking. Merging, deploying, deleting, spending money, force pushes, messages as you and anything else public still need your yes.
