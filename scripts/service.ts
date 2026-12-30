import { spawnSync } from "node:child_process";
import { join } from "node:path";

if (process.platform === "linux") {
  const { config, repoRoot } = await import("../src/config.ts");
  const { runSystemd } = await import("./systemd.ts");
  try {
    await runSystemd(process.argv[2] ?? "", repoRoot, config.dataDir);
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

if (process.platform !== "win32") {
  console.error("The background service only works on Windows and Linux. Run npm start here, or set up your own service for it.");
  process.exit(1);
}

const result = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "service.ps1"), ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) console.error(`Couldn't run PowerShell: ${result.error.message}`);
process.exit(result.status ?? 1);
