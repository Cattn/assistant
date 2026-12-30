# Compatibility

## T3 Code versions

Tested with T3 Code `0.1.18-nightly.20261226.6805`.

The bot reads T3 Code's internal database (read-only) and uses internal calls that aren't meant for others, so any T3 Code update can break it. When the running version or the database layout is different, `data/assistant.log` says so. A different version often still works.

## Other systems

The bot is made and used on Windows. It has never been run on macOS or Linux. These parts only work on Windows, and say so elsewhere:

- the `service:` commands. Use `npm start`, or your own launchd or systemd service.
- capturing the screen, as a picture or a video. Screenshots of web pages don't need it.

The rest might work, but nobody has tried it.

## The background service

`npm run service:install` runs the bot hidden and starts it when you log in. `service:start`, `service:stop`, `service:restart`, `service:status` and `service:uninstall` do what they say. Without the install, `service:start` still runs it in the background, but not after a reboot.
