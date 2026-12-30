import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { onPath } from "../src/lib/exec.ts";

export const unitName = "discord-assistant.service";

export interface UnitOptions {
  repo: string;
  node: string;
  path: string;
}

const inStore = (path: string): boolean => path.startsWith("/nix/store/");

// Nix deletes unused store paths, and npm adds folders that only matter while it runs.
export const lastingPath = (path: string): string =>
  [...new Set(path.split(":"))].filter((folder) => folder.startsWith("/") && !inStore(folder) && !folder.includes("/node_modules/")).join(":");

export const pickNode = (running: string, path: string): string => {
  const found = onPath(["node"], path);
  return found && realpathSync(found) === realpathSync(running) ? found : running;
};

const escape = (value: string): string => {
  if (/[\r\n]/.test(value)) throw new Error("A path with a line break can't go in a systemd unit.");
  return value.replaceAll("%", "%%");
};
const quoted = (value: string): string => `"${escape(value).replace(/["\\]/g, "\\$&")}"`;

export const unitText = ({ repo, node, path }: UnitOptions): string => `[Unit]
Description=Discord assistant
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${escape(repo)}
ExecStart=${quoted(node)} ${quoted(join(repo, "src", "main.ts")).replaceAll("$", "$$$$")}
Environment=${quoted(`PATH=${path}`)}
UMask=0077
Restart=on-failure
RestartSec=15
RestartPreventExitStatus=2

[Install]
WantedBy=default.target
`;

export const runSystemd = async (action: string, repo: string, dataDir: string, waitMs = 4_000): Promise<void> => {
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}` };
  const unit = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", unitName);

  const systemctl = (...args: string[]): string => {
    const result = spawnSync("systemctl", ["--user", ...args], { encoding: "utf8", env });
    if (result.error) throw new Error("systemctl isn't here, and the background service needs systemd. Run npm start, or set up your own service.");
    if (result.status !== 0) throw new Error(result.stderr.trim() || `systemctl ${args.join(" ")} failed.`);
    return result.stdout;
  };

  const write = (): void => {
    const lasting = lastingPath(process.env.PATH ?? "");
    const node = pickNode(process.execPath, lasting);
    if (inStore(node)) console.log(`Node is only at ${node}, which Nix can delete. Add Node to your system or user packages, then run this again.`);
    const path = lasting.split(":").includes(dirname(node)) ? lasting : [dirname(node), lasting].filter(Boolean).join(":");
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, unitText({ repo, node, path }));
    systemctl("daemon-reload");
  };

  const status = (): void => {
    const shown = systemctl("show", unitName, "--property=LoadState,ActiveState,SubState,MainPID,UnitFileState");
    const state = Object.fromEntries(shown.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    const installed = state.LoadState === "not-found" ? "not installed" : state.UnitFileState === "enabled" ? "starts by itself" : "doesn't start by itself";
    const running = state.ActiveState === "active" ? `running (pid ${state.MainPID})` : state.SubState === "auto-restart" ? "not running, trying again in a few seconds" : "not running";
    console.log(`service: ${installed}\nbot: ${running}`);
    const log = join(dataDir, "assistant.log");
    if (existsSync(log)) console.log(readFileSync(log, "utf8").trimEnd().split("\n").slice(-5).join("\n"));
  };

  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, waitMs));

  if (action === "install") {
    write();
    systemctl("enable", unitName);
    systemctl("restart", unitName);
    await settle();
    const linger = spawnSync("loginctl", ["show-user", String(process.getuid!()), "--property=Linger", "--value"], { encoding: "utf8", env });
    if (linger.stdout?.trim() === "no") console.log("It stops when you log out, and starts when you log in. To keep it on all the time, like on a server, run: loginctl enable-linger");
  } else if (action === "start") {
    if (!existsSync(unit)) write();
    systemctl("start", unitName);
    await settle();
  } else if (action === "stop") systemctl("stop", unitName);
  else if (action === "restart") {
    systemctl("restart", unitName);
    await settle();
  } else if (action === "uninstall") {
    if (existsSync(unit)) {
      systemctl("disable", "--now", unitName);
      rmSync(unit);
      systemctl("daemon-reload");
    }
  } else if (action !== "status") throw new Error("Use install, start, stop, restart, status or uninstall.");
  status();
};
