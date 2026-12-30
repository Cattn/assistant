import { spawn, spawnSync } from "node:child_process";

const child = spawn(process.argv[2] ?? "", { shell: true, windowsHide: true, stdio: ["ignore", "inherit", "inherit"], detached: process.platform !== "win32" });

const stop = (): void => {
  if (child.pid && child.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  }
  process.exit(1);
};

child.once("error", () => process.exit(1));
child.once("close", (code) => process.exit(code ?? 1));
process.stdin.once("end", stop).once("error", stop).resume();
