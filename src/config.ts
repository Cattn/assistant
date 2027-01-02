import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type ModelChoice, namedChoices, parseChoice } from "./brain/model.ts";
import { decisionSettings } from "./decide/settings.ts";
import type { SpendTarget } from "./decide/spend.ts";
import type { UploadTarget } from "./upload.ts";

export const repoRoot = resolve(import.meta.dirname, "..");
const envFile = join(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const text = (name: string): string | undefined => process.env[name]?.trim() || undefined;

const number = (name: string, fallback: number): number => {
  const parsed = Number(text(name));
  return text(name) && Number.isFinite(parsed) ? parsed : fallback;
};

const path = (name: string, fallback: string): string => {
  const value = text(name) ?? fallback;
  return resolve(value.startsWith("~") ? join(homedir(), value.slice(1)) : value);
};

export const uploadTarget = (host: string | undefined, dir: string | undefined, url: string | undefined): UploadTarget | null =>
  host && dir && url ? { host, dir: dir.replace(/\/+$/, ""), url: url.replace(/\/+$/, "") } : null;

export const spendTarget = (account: string | undefined, key: string | undefined): SpendTarget | null => (account && key ? { account, key } : null);

const uploadParts = [text("UPLOAD_HOST"), text("UPLOAD_DIR"), text("UPLOAD_URL")] as const;
const upload = uploadTarget(...uploadParts);

const optionalChoice = (value: string | undefined): ModelChoice | null => (value ? parseChoice(value) : null);

export const defaults = { brain: "claudeAgent:claude-opus-5-6:effort=medium", guest: "claude-opus-5-6" };

export const config = {
  discordToken: text("DISCORD_TOKEN"),
  ownerId: text("OWNER_ID") ?? "",
  ownerName: text("OWNER_NAME") ?? "the owner",
  homeDir: path("HOME_DIR", "~/assistant-home"),
  leadsDir: path("LEADS_DIR", "~/assistant-leads"),
  dataDir: path("DATA_DIR", join(repoRoot, "data")),
  apiPort: number("API_PORT", 47830),
  t3Home: path("T3CODE_HOME", "~/.t3"),
  brain: {
    default: parseChoice(text("BRAIN_DEFAULT") ?? defaults.brain),
    spare: optionalChoice(text("BRAIN_SPARE")),
    spareWhenBehind: number("BRAIN_SPARE_WHEN_BEHIND", 20),
    usageHub: text("USAGE_HUB"),
    rotateHours: number("BRAIN_ROTATE_HOURS", 0),
    rotateIdleMinutes: number("BRAIN_ROTATE_IDLE_MINUTES", 45),
    stuckMinutes: number("BRAIN_STUCK_MINUTES", 45),
  },
  guest: {
    model: text("GUEST_MODEL") ?? defaults.guest,
    claudeHome: path("GUEST_CLAUDE_HOME", "~/.claude"),
    perPersonPer10Min: number("GUEST_PER_PERSON_PER_10_MIN", 15),
    perHour: number("GUEST_PER_HOUR", 80),
  },
  leadModels: namedChoices(text("LEAD_MODELS") ?? ""),
  chartColor: text("CHART_COLOR"),
  digestMinutes: number("DIGEST_MINUTES", 30),
  decisions: decisionSettings({
    uses: text("DECISIONS"), project: text("DECISION_PROJECT"), location: text("DECISION_LOCATION"), model: text("DECISION_MODEL"), apiKey: text("DECISION_API_KEY"),
  }),
  spend: spendTarget(text("VERTEX_SPEND_ACCOUNT"), text("VERTEX_SPEND_KEY")),
  upload,
  uploadUnfinished: !upload && uploadParts.some(Boolean),
};

delete process.env.DISCORD_TOKEN;
delete process.env.DECISION_API_KEY;
delete process.env.VERTEX_SPEND_KEY;

export type Config = typeof config;
