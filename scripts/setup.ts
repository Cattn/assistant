import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { looksLikeToken, looksLikeUserId, saveSecret, saveSetting, secretNames } from "../src/env-file.ts";

const repo = resolve(import.meta.dirname, "..");
const [action, name = "", value = ""] = process.argv.slice(2);

const usage = `node scripts/setup.ts check                 what's ready and what's missing
node scripts/setup.ts suggest               settings that fit how you use T3 Code
node scripts/setup.ts set NAME VALUE        save a setting in .env
node scripts/setup.ts secret NAME FILE      save a secret from a file in .env, without showing it`;

const botState = async (dataDir: string, port: number): Promise<string> => {
  const file = join(dataDir, "api-token");
  const authorization = existsSync(file) ? `Bearer ${readFileSync(file, "utf8").trim()}` : "";
  const response = await fetch(`http://127.0.0.1:${port}/`, { headers: { authorization }, signal: AbortSignal.timeout(3_000) }).catch(() => null);
  if (!response) return "not running";
  return response.status === 404 && authorization ? "running" : `not running, and something else uses port ${port}. Set another API_PORT`;
};

const runCheck = async (): Promise<boolean> => {
  const { config } = await import("../src/config.ts");
  const { checkSetup } = await import("../src/setup.ts");
  const { providerOf } = await import("../src/suggest.ts");
  const { exec } = await import("../src/lib/exec.ts");
  const { t3Warnings } = await import("../src/t3/compat.ts");
  const { T3Reader } = await import("../src/t3/reader.ts");
  const { readT3Settings } = await import("../src/t3/settings.ts");
  const report = await checkSetup(config);
  const missing = [...report.missing];
  const notes = [...report.warnings];
  const token = config.discordToken;
  if (!existsSync(join(repo, "node_modules", "discord.js"))) missing.push("The packages aren't installed. Run npm install.");
  if (!token) missing.push("DISCORD_TOKEN isn't set in .env.");
  else if (!looksLikeToken(token)) missing.push("DISCORD_TOKEN is set, but doesn't look like a bot token.");
  if (!config.ownerId) missing.push("OWNER_ID isn't set in .env.");
  else if (!looksLikeUserId(config.ownerId)) missing.push("OWNER_ID isn't a Discord user ID.");
  if (existsSync(config.t3Home)) {
    const reader = new T3Reader(config.t3Home);
    notes.push(...t3Warnings(config.t3Home, reader));
    if (!(await reader.isRunning())) missing.push("T3 Code isn't running. Open it.");
    const settings = readT3Settings(config.t3Home);
    for (const choice of [config.brain.default, config.brain.spare]) {
      if (choice && !providerOf(settings, choice.provider)?.enabled) notes.push(`The provider ${choice.provider} isn't set up or is off in T3 Code.`);
    }
  }
  if (!report.warnings.some((line) => line.includes("(gh)")) && !(await exec("gh", ["auth", "status"], { timeoutMs: 15_000 }).then(() => true, () => false))) notes.push("The GitHub CLI isn't signed in. Run gh auth login.");
  const envFile = join(repo, ".env");
  const parsed = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : null;
  const owner = join(config.homeDir, "OWNER.md");
  console.log([
    missing.length ? "Needed before it can start:" : "Everything it needs is there.",
    ...missing.map((line) => `- ${line}`),
    ...(notes.length ? ["Worth a look:", ...notes.map((line) => `- ${line}`)] : []),
    "Where things are:",
    `- bot: ${await botState(config.dataDir, config.apiPort)}`,
    `- your own rules: ${owner}${existsSync(owner) ? "" : " (not written yet)"}`,
    `- log: ${join(config.dataDir, "assistant.log")}`,
    parsed ? "Settings in .env:" : "There's no .env yet, so these are all defaults.",
    ...Object.entries(parsed ?? {}).filter(([, text]) => text).map(([key, text]) => `- ${key}${secretNames.has(key) ? " is set" : `=${text}`}`),
  ].join("\n"));
  return !missing.length;
};

const runSuggest = async (): Promise<void> => {
  const { config, defaults } = await import("../src/config.ts");
  const { suggestionText } = await import("../src/suggest.ts");
  const { T3Reader } = await import("../src/t3/reader.ts");
  const { readT3Settings } = await import("../src/t3/settings.ts");
  const reader = new T3Reader(config.t3Home);
  const day = 86_400_000;
  const use = (days: number) => (existsSync(reader.file) ? reader.use(Date.now() - days * day) : null);
  let month: ReturnType<typeof use> = null;
  let week: ReturnType<typeof use> = null;
  try {
    [month, week] = [use(30), use(7)];
  } catch (error) {
    console.log(`Couldn't read T3 Code's history, so this goes by its settings only: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  console.log(suggestionText({ month, week, settings: readT3Settings(config.t3Home), defaults }));
};

try {
  if (action === "check") process.exitCode = (await runCheck()) ? 0 : 1;
  else if (action === "suggest") await runSuggest();
  else if (action === "set" && name) {
    if (secretNames.has(name)) throw new Error(`${name} is a secret. Use secret with a file, or put it in .env by hand.`);
    saveSetting(repo, name, value);
    console.log(`${name} is saved.`);
  } else if (action === "secret" && name && value) {
    saveSecret(repo, name, value);
    console.log(`${name} is saved.`);
  } else {
    console.log(usage);
    process.exitCode = action ? 1 : 0;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
