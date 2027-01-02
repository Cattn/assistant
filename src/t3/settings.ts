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
  url?: unknown;
}

const entries = (value: unknown): [string, Entry][] => (value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value as Record<string, Entry>) : []);

const readRaw = (t3Home: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(join(t3Home, "userdata", "settings.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

export const usageHubUrl = (t3Home: string, id: string | undefined): string | null => {
  const hubs = entries(readRaw(t3Home)?.usageLimitSources).filter(([, entry]) => entry?.enabled !== false);
  const url = (id ? hubs.find(([name]) => name === id) : hubs[0])?.[1]?.url;
  return typeof url === "string" ? url : null;
};

export const readT3Settings = (t3Home: string): T3Settings | null => {
  const raw = readRaw(t3Home);
  if (!raw) return null;
  return {
    providers: entries(raw.providerInstances).map(([id, entry]) => ({ id, driver: typeof entry?.driver === "string" ? entry.driver : id, enabled: entry?.enabled !== false })),
    hubs: entries(raw.usageLimitSources).filter(([, entry]) => entry?.enabled !== false).map(([id]) => id),
    autoResume: typeof raw.autoResumeLimitedThreads === "boolean" ? raw.autoResumeLimitedThreads : null,
  };
};
