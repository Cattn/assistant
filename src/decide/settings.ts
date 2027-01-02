import type { DecisionSettings } from "./client.ts";

export const decisionUseNames = ["guests", "handoff"] as const;
export type DecisionUse = (typeof decisionUseNames)[number];

export interface Decisions extends DecisionSettings {
  uses: DecisionUse[];
  problem: string | null;
}

const locations = ["global", "us", "eu"];
const projectId = /^[a-z][a-z0-9.:-]{4,61}[a-z0-9]$/;
const modelId = /^[a-z0-9][a-z0-9.-]{2,60}$/;

const readUses = (value: string): { uses: DecisionUse[]; unknown: string[] } => {
  const names = value.toLowerCase().split(",").map((name) => name.trim()).filter(Boolean);
  if (names.length === 1 && names[0] === "all") return { uses: [...decisionUseNames], unknown: [] };
  return { uses: decisionUseNames.filter((name) => names.includes(name)), unknown: names.filter((name) => !decisionUseNames.includes(name as DecisionUse)) };
};

const wrong = (name: string, value: string): string | null => {
  if (!value) return null;
  const { unknown } = readUses(name === "DECISIONS" ? value : "");
  if (unknown.length) return `DECISIONS doesn't know ${unknown.map((entry) => `"${entry}"`).join(", ")}. Use all, or any of ${decisionUseNames.join(", ")} with commas between them.`;
  if (name === "DECISION_LOCATION" && !locations.includes(value)) return `DECISION_LOCATION is ${locations.join(", ")}.`;
  if (name === "DECISION_PROJECT" && !projectId.test(value)) return "DECISION_PROJECT is a Google Cloud project ID, like my-project-123.";
  if (name === "DECISION_MODEL" && !modelId.test(value)) return "DECISION_MODEL is a model name, like gemini-decision-2.";
  if (name === "DECISION_API_KEY" && !/^[\w.-]{20,}$/.test(value)) return "That doesn't look like a Gemini API key.";
  return null;
};

export const checkDecisionSetting = (name: string, value: string): void => {
  const problem = wrong(name, value);
  if (problem) throw new Error(problem);
};

export const decisionSettings = (input: { uses?: string; project?: string; location?: string; model?: string; apiKey?: string }): Decisions => {
  const settings = { project: input.project, location: input.location ?? "global", model: input.model ?? "gemini-decision-2", apiKey: input.apiKey };
  if (!input.uses) return { ...settings, uses: [], problem: null };
  const bad = [["DECISION_LOCATION", settings.location], ["DECISION_PROJECT", settings.project ?? ""], ["DECISION_MODEL", settings.model], ["DECISION_API_KEY", settings.apiKey ?? ""]]
    .map(([name, value]) => wrong(name!, value!)).find(Boolean);
  const problem = bad ?? (settings.project || settings.apiKey ? null : "It needs DECISION_PROJECT or DECISION_API_KEY in .env.");
  const uses = problem ? [] : readUses(input.uses).uses;
  const warnings = [uses.length ? "" : "The decision model is off.", problem ?? "", wrong("DECISIONS", input.uses) ?? ""].filter(Boolean);
  return { ...settings, uses, problem: warnings.join(" ") || null };
};
