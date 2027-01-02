# Compatibility

## T3 Code versions

Tested with T3 Code `0.1.19-nightly.20270101.7146`.

The bot reads T3 Code's internal database (read-only) and uses internal calls that aren't meant for others, so any T3 Code update can break it. When the running version or the database layout is different, `data/assistant.log` says so. A different version often still works.

## Other systems

The bot is made and used on Windows. It also runs on Linux, see below. It has never been run on macOS, where the `service:` commands don't work: use `npm start`, or your own launchd service.

Capturing the screen, as a picture or a video, only works on Windows. Screenshots of web pages work everywhere.

## Linux

Tested on NixOS without a screen. It needs no desktop:

- T3 Code can run as a server, without the desktop app. The bot uses `~/.t3/bin/t3`, or else the `t3` on `PATH`.
- Page screenshots use Chrome, Chromium or Edge from `PATH`, or else the copy T3 Code downloads. That copy needs some system libraries, which `t3 browser setup` installs on common distributions.
- [Charts](charts.md) use the same browser. They bring their own font for Latin, Greek and Cyrillic text. Emoji and other scripts come from the system's fonts, so on a server install `fonts-noto-color-emoji`, and `fonts-noto-cjk` for Chinese, Japanese and Korean.

### NixOS

- The guest agent runs a Claude program that comes with the npm packages. It needs `programs.nix-ld.enable = true;`.
- For page screenshots, add `pkgs.chromium` to your packages. T3 Code's own copy usually doesn't start.
- Have Node in your system or user packages, not only in a `nix shell`, so the service still finds it after a garbage collection.
- To keep the service on without a login, set `users.users.<name>.linger = true;`.

## The background service

`npm run service:install` runs the bot in the background and starts it when you log in. `service:start`, `service:stop`, `service:restart`, `service:status` and `service:uninstall` do what they say. Without the install, `service:start` still runs it in the background, but not after a reboot.

On Windows it's a scheduled task. On Linux it's a systemd user service, `~/.config/systemd/user/discord-assistant.service`, and needs no root. It stops when you log out, unless you run `loginctl enable-linger` once. The install saves your current `PATH` in it, so run it again when the bot can't find a program you installed later.
