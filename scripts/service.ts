import { spawnSync } from "node:child_process";
import { join } from "node:path";

if (process.platform !== "win32") {
  console.error("The background service only works on Windows. Run npm start here, or set up your own service for it.");
  process.exit(1);
}

const result = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "service.ps1"), ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) console.error(`Couldn't run PowerShell: ${result.error.message}`);
process.exit(result.status ?? 1);
