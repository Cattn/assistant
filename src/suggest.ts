import type { ModelUse, T3Use } from "./t3/reader.ts";
import type { T3Provider, T3Settings } from "./t3/settings.ts";

export interface Suggestion {
  name: string;
  value: string;
  why: string;
}

export interface SuggestInput {
  month: T3Use | null;
  week: T3Use | null;
  settings: T3Settings | null;
  defaults: { brain: string; guest: string };
}

const enoughTurns = 20;
const builtIn = ["claudeAgent", "codex"];

export const providerOf = (settings: T3Settings | null, id: string): T3Provider | null =>
  settings?.providers.find((provider) => provider.id === id) ?? (builtIn.includes(id) ? { id, driver: id, enabled: true } : null);

const choiceOf = (use: ModelUse, driver: string): string => {
  const option = driver === "codex" ? "reasoningEffort" : "effort";
  return [use.provider, use.model, ...(use.effort ? [`${option}=medium`] : [])].join(":");
};

export const suggest = ({ month, week, settings, defaults }: SuggestInput): Suggestion[] => {
  const recent = week && week.turns >= enoughTurns ? week : month;
  const favorite = (driver: string): ModelUse | undefined => recent?.models.find((use) => {
    const provider = providerOf(settings, use.provider);
    return provider?.enabled && provider.driver === driver && !/["%\s:]/.test(use.provider + use.model);
  });
  const claudes = [...new Set([...(settings?.providers.map((provider) => provider.id) ?? []), "claudeAgent"])]
    .map((id) => providerOf(settings, id))
    .filter((provider) => provider?.enabled && provider.driver === "claudeAgent");
  const claude = favorite("claudeAgent");
  const codex = favorite("codex");
  const hubs = settings?.hubs ?? [];
  const list: Suggestion[] = [];

  if (claude) {
    list.push({ name: "BRAIN_DEFAULT", value: choiceOf(claude, "claudeAgent"), why: `your most used Claude model lately (${claude.turns} turns). Medium effort answers chat quickly and uses less, bigger jobs get their own thread anyway` });
  } else if (codex && !claudes.length) {
    list.push({ name: "BRAIN_DEFAULT", value: choiceOf(codex, "codex"), why: "no Claude provider is on in T3 Code, and this is your most used Codex model. The usage features are made for Claude as the default, so they do less here" });
  } else {
    const [provider = "claudeAgent"] = [claudes.some((entry) => entry!.id === "claudeAgent") ? "claudeAgent" : claudes[0]?.id];
    list.push({ name: "BRAIN_DEFAULT", value: [provider, ...defaults.brain.split(":").slice(1)].join(":"), why: "the normal default, there's not enough Claude use yet to go by" });
  }

  const claudeFirst = Boolean(claude) || claudes.length > 0;
  if (claudeFirst && codex && hubs.length) list.push({ name: "BRAIN_SPARE", value: choiceOf(codex, "codex"), why: "you use Codex too and have a usage hub, so it can step in when Claude runs out. Leave it empty to always stay on Claude" });
  else list.push({ name: "BRAIN_SPARE", value: "", why: !claudeFirst ? "switching only works from Claude to Codex" : !hubs.length ? "switching needs a usage hub in T3 Code, and none is set up" : "switching needs Codex, and you haven't used it lately" });

  if (hubs.length > 1) list.push({ name: "USAGE_HUB", value: hubs[0]!, why: `there are ${hubs.length} hubs (${hubs.join(", ")}), so pick the one with the accounts the brain uses` });
  else list.push({ name: "USAGE_HUB", value: "", why: hubs.length ? "there's only one hub, and the first one is used by itself" : "no hub is set up. Without one, the bot's status and /usage stay empty, the rest works" });

  list.push({ name: "GUEST_MODEL", value: defaults.guest, why: "guests are strangers trying things out, and a stronger model is harder to trick. A smaller one uses less" });
  if (claudes.length > 1) list.push({ name: "GUEST_PER_HOUR", value: "80", why: `the default, you have ${claudes.length} Claude providers` });
  else list.push({ name: "GUEST_PER_HOUR", value: "30", why: "guest answers use the same Claude plan as you, so this keeps a busy channel from using it up. The default is 80" });
  list.push({ name: "BRAIN_ROTATE_HOURS", value: "0", why: "the default, off. T3 Code can keep the context small by itself, with Compact idle threads and Auto-compact after in its settings. Without those, use 24 to clear it once a day, since a long context costs more per message" });

  const perDay = month?.days ? month.startedByUser / month.days : 0;
  list.push(perDay >= 10
    ? { name: "DIGEST_MINUTES", value: "60", why: `you start about ${Math.round(perDay)} threads a day, and every digest uses a turn. The default is 30` }
    : { name: "DIGEST_MINUTES", value: "30", why: "the default. Use 0 if you'd rather check your own threads in T3 Code" });
  return list;
};

export const describeUse = (month: T3Use | null, settings: T3Settings | null): string[] => {
  const facts = month?.turns
    ? [
      `- ${month.turns} turns in ${month.threads} threads and ${month.projects} projects, on ${month.days} days`,
      `- ${month.startedByUser} threads started by you`,
      `- at the busiest moment ${month.threadsAtOnce} threads and ${month.projectsAtOnce} projects at once`,
      "- models:",
      ...month.models.slice(0, 8).map((use) => `  - ${use.provider} · ${use.model}${use.effort ? ` · mostly ${use.effort} effort` : ""}: ${use.turns} turns`),
    ]
    : ["- no turns yet, so the suggestions below are mostly the defaults"];
  return [
    ...facts,
    `- providers in the settings: ${settings?.providers.map((provider) => `${provider.id}${provider.driver === provider.id ? "" : ` (${provider.driver})`}${provider.enabled ? "" : ", off"}`).join("; ") || "nothing saved, T3 Code's own defaults"}`,
    `- usage hubs: ${settings?.hubs.join(", ") || "none"}`,
    `- auto-resume after running out of usage: ${settings?.autoResume === null || !settings ? "not changed from T3 Code's default" : settings.autoResume ? "on" : "off, turn it on in T3 Code so the bot can finish turns that were cut off"}`,
  ];
};

export const suggestionText = (input: SuggestInput): string => [
  "Your T3 Code use in the last 30 days. Counts and settings only:",
  ...describeUse(input.month, input.settings),
  "",
  "Suggested settings:",
  ...suggest(input).flatMap(({ name, value, why }) => [`- ${name}=${value}${value ? "" : " (empty)"}`, `  ${why}.`]),
].join("\n");
