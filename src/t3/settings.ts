import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface T3Provider {
  id: string;
  driver: string;
  enabled: boolean;
}

export interface T3Settings {
  providers: T3Provider[];
  hubs: string[];
  autoResume: boolean | null;
}

interface Entry {
  driver?: unknown;
  enabled?: unknown;
}

const entries = (value: unknown): [string, Entry][] => (value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value as Record<string, Entry>) : []);

export const readT3Settings = (t3Home: string): T3Settings | null => {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(join(t3Home, "userdata", "settings.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  return {
    providers: entries(raw.providerInstances).map(([id, entry]) => ({ id, driver: typeof entry?.driver === "string" ? entry.driver : id, enabled: entry?.enabled !== false })),
    hubs: entries(raw.usageLimitSources).filter(([, entry]) => entry?.enabled !== false).map(([id]) => id),
    autoResume: typeof raw.autoResumeLimitedThreads === "boolean" ? raw.autoResumeLimitedThreads : null,
  };
};
