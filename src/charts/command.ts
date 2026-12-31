import { readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { repoRoot } from "../config.ts";
import { findBrowser, outputFile } from "../media.ts";
import { renderSpec } from "./render.ts";
import { kindNames, parseSpec, readSpec, type Spec } from "./spec.ts";
import { sourceColor } from "./presets.ts";

export interface ChartSettings {
  home: string;
  t3Home: string;
  color: string | undefined;
}

export interface ChartRequest {
  path: string | null;
  stdin: string;
  theme?: string | undefined;
  light: boolean;
}

const maxBytes = 1_000_000;

export const chartHelp = (kind?: string): string => {
  const doc = readFileSync(join(repoRoot, "docs", "charts.md"), "utf8").replace(/\r\n/g, "\n").trim();
  if (!kind) return doc;
  const wanted = kind === "area" ? "line" : kind;
  const section = doc.split(/^(?=### )/m).find((part) => part.startsWith(`### ${wanted}\n`));
  if (!section) throw new Error(`There's no kind called "${kind}". Use one of: ${kindNames.join(", ")}.`);
  return section.split(/^## /m)[0]!.trim();
};

const read = ({ path, stdin }: ChartRequest): Spec => {
  if (path === null) {
    if (!stdin.trim()) throw new Error("Nothing came in through stdin. Pipe the spec in, or give a file.");
    return parseSpec(stdin);
  }
  if (statSync(path).size > maxBytes) throw new Error("That file is over 1 MB. Shorten the data first.");
  const text = readFileSync(path, "utf8");
  const kind = extname(path).toLowerCase();
  if (kind === ".svg") return readSpec({ kind: "custom", svg: text });
  if (kind === ".html" || kind === ".htm") return readSpec({ kind: "custom", html: text });
  return parseSpec(text);
};

const defaultColor = (color: string | undefined): string | undefined => {
  try {
    return color === undefined ? undefined : sourceColor(color);
  } catch (error) {
    throw new Error(`CHART_COLOR in .env doesn't work. ${(error as Error).message}`);
  }
};

let queue: Promise<unknown> = Promise.resolve();

export const makeChart = async (settings: ChartSettings, request: ChartRequest): Promise<string> => {
  const spec = read(request);
  if (request.theme !== undefined) spec.theme = request.theme;
  if (request.light) spec.mode = "light";
  const work = queue.then(() => renderSpec(spec, { browser: findBrowser(settings.t3Home), source: spec.theme === undefined ? defaultColor(settings.color) : undefined }));
  queue = work.catch(() => undefined);
  const { png, problems } = await work;
  const file = outputFile(settings.home, `${spec.kind}.png`);
  writeFileSync(file, png);
  return problems.length ? `${file}\nlook at it before posting, and fix these if they matter:\n${problems.slice(0, 12).map((problem) => `- ${problem}`).join("\n")}${problems.length > 12 ? `\n- and ${problems.length - 12} more like that` : ""}` : file;
};
