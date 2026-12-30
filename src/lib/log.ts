import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";

const file = join(config.dataDir, "assistant.log");
const maxBytes = 5_000_000;

export const log = (message: string): void => {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  try {
    mkdirSync(config.dataDir, { recursive: true });
    if (existsSync(file) && statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
    appendFileSync(file, `${line}\n`);
  } catch {}
};

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
