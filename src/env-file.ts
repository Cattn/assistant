import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { namedChoices, parseChoice } from "./brain/model.ts";
import { sourceColor } from "./charts/presets.ts";
import { checkDecisionSetting } from "./decide/settings.ts";

export const secretNames = new Set(["DISCORD_TOKEN", "DECISION_API_KEY", "VERTEX_SPEND_KEY"]);

const numbers = new Set([
  "API_PORT", "BRAIN_SPARE_WHEN_BEHIND", "BRAIN_ROTATE_HOURS", "BRAIN_ROTATE_IDLE_MINUTES", "BRAIN_STUCK_MINUTES",
  "GUEST_PER_PERSON_PER_10_MIN", "GUEST_PER_HOUR", "DIGEST_MINUTES",
]);

export const looksLikeToken = (value: string): boolean => /^[\w-]{20,}\.[\w-]{5,}\.[\w-]{25,}$/.test(value);

export const looksLikeUserId = (value: string): boolean => /^\d{15,22}$/.test(value);

const quoted = (value: string): string => {
  if (!/[\s#'"`]/.test(value)) return value;
  const mark = ["'", "`", '"'].find((entry) => !value.includes(entry));
  if (!mark) throw new Error("That value mixes every kind of quote. Leave one kind out.");
  return `${mark}${value}${mark}`;
};

const check = (name: string, value: string): void => {
  if (/[\r\n]/.test(value)) throw new Error(`${name} has to be one line.`);
  if (name === "DISCORD_TOKEN" && !looksLikeToken(value)) throw new Error("That doesn't look like a bot token. Copy it from the Bot page in the Developer Portal, it's three parts with dots between them.");
  if (!value) return;
  if (name === "OWNER_ID" && !looksLikeUserId(value)) throw new Error("OWNER_ID is a long number, not a name.");
  if (numbers.has(name) && !/^\d+(\.\d+)?$/.test(value)) throw new Error(`${name} has to be a number.`);
  if (name === "BRAIN_DEFAULT" || name === "BRAIN_SPARE") parseChoice(value);
  if (name === "LEAD_MODELS") namedChoices(value);
  if (name === "CHART_COLOR") sourceColor(value);
  checkDecisionSetting(name, value);
};

export const saveSetting = (folder: string, name: string, value: string): void => {
  const example = readFileSync(join(folder, ".env.example"), "utf8");
  const file = join(folder, ".env");
  if (!Object.hasOwn(parseEnv(example), name)) throw new Error(`There's no setting called ${name}.`);
  check(name, value);
  const line = `${name}=${quoted(value)}`;
  const lines = (existsSync(file) ? readFileSync(file, "utf8") : example).replace(/\r?\n$/, "").split(/\r?\n/);
  const isIt = (text: string): boolean => new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(text);
  const at = lines.findIndex(isIt);
  const rest = lines.filter((text) => !isIt(text));
  rest.splice(at < 0 ? rest.length : at, 0, line);
  writeFileSync(file, `${rest.join("\n")}\n`, { mode: 0o600 });
};

export const saveSecret = (folder: string, name: string, from: string): void => {
  if (!secretNames.has(name)) throw new Error(`${name} isn't a secret. Use set for it.`);
  saveSetting(folder, name, readFileSync(from, "utf8").replace(/^\uFEFF/, "").trim());
};
