import { z } from "zod";
import { shapeNames } from "./draw.ts";
import { parseTime } from "./scale.ts";
import { seriesCount } from "./theme.ts";

export const clean = (value: string): string =>
  value.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();

const words = (max: number) => z.string({ error: "should be text in quotes" }).max(max, `is over ${max} characters`).transform(clean);
const label = z.union([z.string(), z.number()], { error: "should be a label, as text" }).transform((value) => clean(String(value))).refine((value) => value.length <= 200, "is over 200 characters");
const amount = z.number({ error: "should be a plain number, without quotes or a unit. Put the unit in \"unit\", and use null for a missing value" }).refine((value) => Math.abs(value) <= 1e300, "is too big");
const maybe = z.union([amount, z.null()], { error: "should be a plain number, or null when it's missing. Put the unit in \"unit\"" });
const color = z.union([z.string().max(40), z.number()], { error: "should be a color" });
const time = z.union([z.string(), z.number()], { error: "should be a date like 2026-01-31, 2026-01-31 14:00 or 14:00" });

const rows = <T extends z.ZodType>(row: T, max: number, what = "rows") =>
  z.array(row, { error: "should be a list of rows" }).min(1, "is empty, give at least one row").max(max, `has over ${max} ${what}. Group or shorten the data first`);
const row = <A extends z.ZodType, B extends z.ZodType>(first: A, rest: B, example: string) =>
  z.tuple([first], rest, { error: `should be a row like ${example}` }).refine((value) => value.length > 1, `has no value, a row looks like ${example}`);

const look = {
  title: words(160).optional(),
  subtitle: words(240).optional(),
  note: words(240).optional(),
};
const outer = { theme: z.string().max(40).optional(), mode: z.enum(["dark", "light"], { error: "is dark or light" }).optional() };
const numbers = {
  unit: z.string().max(16, "is over 16 characters").transform((value) => value.replace(/[\u0000-\u001f\u2028-\u202e]/g, " ")).optional(),
  decimals: z.number().int().min(0).max(8).optional(),
};
const colors = {
  colors: z.union([z.enum(["one", "many"]), z.record(z.string(), color)], { error: "is \"one\", \"many\", or an object from a label or series name to a color" }).optional(),
  highlight: z.union([label.transform((value) => [value]), z.array(label)], { error: "is a label, or a list of labels" }).optional(),
};
const series = { series: z.array(label, { error: "is a list of names, one for each value in a row" }).max(seriesCount, `has over ${seriesCount} names, more colors than anyone can tell apart. Put the smallest together as "other"`).optional() };
const goal = { goal: z.strictObject({ value: amount, label: words(60).optional() }).optional() };

const bars = z.strictObject({
  kind: z.literal("bars"), ...look, ...numbers, ...colors, ...series, ...goal,
  data: rows(row(label, maybe, '["Mon", 12]'), 40),
  direction: z.enum(["horizontal", "vertical"]).optional(),
  stacked: z.boolean().optional(),
  sort: z.boolean().optional(),
});

const line = z.strictObject({
  kind: z.enum(["line", "area"]), ...look, ...numbers, ...colors, ...series, ...goal,
  data: rows(row(z.union([z.string(), z.number()]), maybe, '["2026-01-31", 12]'), 3_000),
  stacked: z.boolean().optional(),
  events: z.array(z.tuple([z.union([z.string(), z.number()]), label], { error: 'should look like ["2026-01-31", "launch"]' })).max(8, "has over 8 events, keep the ones that matter").optional(),
  from: amount.optional(),
  to: amount.optional(),
  xLabel: words(80).optional(),
});

const donut = z.strictObject({
  kind: z.literal("donut"), ...look, ...numbers, ...colors,
  data: rows(z.tuple([label, amount], { error: 'should be a row like ["rent", 900]' }), seriesCount, 'parts. Put the smallest together as "other", or use bars'),
  style: z.enum(["ring", "bar"]).optional(),
  center: words(24).optional(),
  centerLabel: words(40).optional(),
});

const progress = z.strictObject({
  kind: z.literal("progress"), ...look, ...numbers, ...colors,
  data: rows(z.union([z.tuple([label, amount]), z.tuple([label, amount, amount])], { error: 'should be a row like ["upload", 62] or ["pages", 340, 500]' }), 10),
  max: amount.optional(),
  style: z.enum(["bar", "ring"]).optional(),
});

const scatter = z.strictObject({
  kind: z.literal("scatter"), ...look, ...colors,
  data: rows(z.union([z.tuple([label, amount, amount]), z.tuple([label, amount, amount, label]), z.tuple([label, amount, amount, label, amount])], { error: 'should be a row like ["name", 3, 7], ["name", 3, 7, "group"] or ["name", 3, 7, "group", 20] with a size' }), 1_500),
  xLabel: words(80).optional(),
  yLabel: words(80).optional(),
  xUnit: numbers.unit,
  yUnit: numbers.unit,
  labels: z.enum(["all", "highlight", "none"]).optional(),
});

const heatmap = z.strictObject({
  kind: z.literal("heatmap"), ...look, ...numbers,
  columns: z.array(label, { error: "is a list of column names" }).min(1).max(60, "has over 60 columns"),
  data: rows(row(label, maybe, '["Mon", 1, 4, 2]'), 40),
  values: z.boolean().optional(),
});

const calendar = z.strictObject({
  kind: z.literal("calendar"), ...look, ...numbers,
  data: rows(z.tuple([time, amount], { error: 'should be a row like ["2026-01-31", 4]' }), 400, "days"),
});

const timeline = z.strictObject({
  kind: z.literal("timeline"), ...look, ...colors,
  data: rows(z.union([z.tuple([label, time]), z.tuple([label, time, z.union([time, z.null()])]), z.tuple([label, time, z.union([time, z.null()]), label])], { error: 'should be a row like ["design", "2026-01-05", "2026-01-12"], with a group as an optional fourth value. Leave out the end for a single moment' }), 40),
  now: time.optional(),
});

const stat = z.strictObject({
  label: label.optional(),
  value: z.union([amount, words(24)], { error: "should be a number or a short text" }),
  ...numbers,
  change: amount.optional(),
  changeUnit: numbers.unit,
  up: z.enum(["good", "bad", "neutral"], { error: "is good, bad or neutral: what it means when the number goes up" }).optional(),
  trend: z.array(maybe).min(2).max(400).optional(),
  note: words(80).optional(),
  color: color.optional(),
});
const stats = z.strictObject({ kind: z.literal("stats"), ...look, cards: z.array(stat, { error: 'is a list like [{"label": "visits", "value": 1200, "change": 8}]' }).min(1, "is empty, give at least one card").max(8, "has over 8 cards") });

const compare = z.strictObject({
  kind: z.literal("compare"), ...look, ...numbers, ...colors,
  data: rows(z.tuple([label, amount, amount], { error: 'should be a row like ["load time", 4.2, 1.8]' }), 16),
  series: z.tuple([label, label], { error: 'is two names, like ["before", "after"]' }).optional(),
  up: z.enum(["good", "bad", "neutral"]).optional(),
});

const ranking = z.strictObject({
  kind: z.literal("ranking"), ...look, ...numbers, ...colors,
  data: rows(z.union([z.tuple([label, amount]), z.tuple([label, amount, label])], { error: 'should be a row like ["sam", 42] or ["sam", 42, "3 wins"]' }), 15),
  sort: z.boolean().optional(),
});

const box = z.strictObject({ name: label, note: words(120).optional(), color: color.optional(), shape: z.enum(["box", "pill", "cut"], { error: "is box, pill or cut" }).optional() });
const flow = z.strictObject({
  kind: z.literal("flow"), ...look, highlight: colors.highlight,
  arrows: z.array(z.union([z.tuple([label, label]), z.tuple([label, label, label])], { error: 'should look like ["sign up", "verify"] or ["sign up", "verify", "sends an email"]' }), { error: 'is a list like [["sign up", "verify"]]' }).max(40, "has over 40 arrows. Split it into two pictures").default([]),
  boxes: z.array(box, { error: 'is a list like [{"name": "verify", "note": "takes a minute"}]' }).max(20, "has over 20 boxes. Split it into two pictures").optional(),
  direction: z.enum(["right", "down"]).optional(),
});

const custom = z.strictObject({
  kind: z.literal("custom"), ...look,
  svg: z.string().max(600_000).optional(),
  html: z.string().max(600_000).optional(),
  width: z.number().int().min(300).max(2_000).optional(),
});

const kinds = { bars, line, area: line, donut, progress, scatter, heatmap, calendar, timeline, stats, compare, ranking, flow, custom };

export type Bars = z.infer<typeof bars>;
export type Line = z.infer<typeof line>;
export type Donut = z.infer<typeof donut>;
export type Progress = z.infer<typeof progress>;
export type Scatter = z.infer<typeof scatter>;
export type Heatmap = z.infer<typeof heatmap>;
export type Calendar = z.infer<typeof calendar>;
export type Timeline = z.infer<typeof timeline>;
export type Stats = z.infer<typeof stats>;
export type Compare = z.infer<typeof compare>;
export type Ranking = z.infer<typeof ranking>;
export type Flow = z.infer<typeof flow>;
export type CustomSpec = z.infer<typeof custom>;
export type Part = Bars | Line | Donut | Progress | Scatter | Heatmap | Calendar | Timeline | Stats | Compare | Ranking | Flow | CustomSpec;

export interface Sheet {
  kind: "sheet";
  title?: string | undefined;
  subtitle?: string | undefined;
  note?: string | undefined;
  columns?: 1 | 2 | undefined;
  charts: { part: Part; wide: boolean }[];
}

export type Spec = (Part | Sheet) & { theme?: string | undefined; mode?: "dark" | "light" | undefined };

export const kindNames = [...Object.keys(kinds), "sheet"];

const place = (path: PropertyKey[]): string => path.reduce<string>((so, key) => (typeof key === "number" ? `${so}[${key}]` : so ? `${so}.${String(key)}` : String(key)), "");

type Issue = z.core.$ZodIssue;

const deepest = (issue: Issue, value: unknown): { path: PropertyKey[]; message: string } => {
  if (issue.code === "invalid_union" && issue.errors.length) {
    const target = issue.path.reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown> | undefined)?.[key], value);
    const inner = Array.isArray(target) ? issue.errors.find((list) => list.length === 1 && list[0]!.path.length > 0 && list[0]!.code !== "too_big")?.[0] : undefined;
    if (inner) {
      const found = deepest(inner, target);
      return { path: [...issue.path, ...found.path], message: found.message };
    }
  }
  return { path: issue.path, message: issue.message };
};

const explain = (kind: string, fields: string[], error: z.ZodError, value: unknown): string => {
  const said = error.issues.slice(0, 5).map((issue) => {
    if (issue.code === "unrecognized_keys") return `${issue.path.length ? `${place(issue.path)} has` : "there's"} no field called ${issue.keys.map((key) => `"${clean(key).slice(0, 40)}"`).join(", ")}${issue.path.length ? "" : `. ${kind} takes: ${fields.join(", ")}`}`;
    const { path, message } = deepest(issue, value);
    const missing = path.reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown> | undefined)?.[key], value) === undefined;
    return `${place(path) || "the spec"} ${missing ? `is missing. It ${message}` : message}`;
  });
  return [`This ${kind} spec doesn't work:`, ...said.map((entry) => `- ${entry}`), `chart help ${kind} shows how it looks.`].join("\n");
};

const fail = (kind: string, message: string): never => {
  throw new Error(`This ${kind} spec doesn't work:\n- ${message}\nchart help ${kind} shows how it looks.`);
};

const known = (kind: string, field: string, given: string[], names: string[]): void => {
  const wrong = given.find((name) => !names.includes(name));
  if (wrong !== undefined) fail(kind, `${field} names "${wrong.slice(0, 60)}", but there's only: ${names.slice(0, 12).map((name) => `"${name.slice(0, 40)}"`).join(", ")}${names.length > 12 ? " and more" : ""}`);
};

const checkSeries = (spec: Bars | Line): void => {
  const count = spec.data[0]!.length - 1;
  const odd = spec.data.findIndex((entry) => entry.length - 1 !== count);
  if (odd >= 0) fail(spec.kind, `data[${odd}] has ${spec.data[odd]!.length - 1} values and data[0] has ${count}. Every row needs the same number, use null for a missing one`);
  if (count > seriesCount) fail(spec.kind, `there are ${count} values in a row, ${seriesCount} is the most. Put the smallest together as "other"`);
  if (count > 1 && !spec.series) fail(spec.kind, `there are ${count} values in a row, so "series" has to name them, like "series": ["2025", "2026"]`);
  if (spec.series && spec.series.length !== count) fail(spec.kind, `"series" has ${spec.series.length} names, but a row has ${count} values`);
  if (spec.data.every((entry) => entry.slice(1).every((value) => value === null))) fail(spec.kind, "every value is missing, there's nothing to draw");
  if (spec.stacked && spec.data.some((entry) => entry.slice(1).some((value) => typeof value === "number" && value < 0)) && spec.kind !== "bars") fail(spec.kind, "stacked areas can't have negative values. Leave out \"stacked\"");
};

const sums = (kind: string, values: number[]): void => {
  if (values.some((value) => value < 0)) fail(kind, "parts of a total can't be negative. Use bars");
  if (!values.some((value) => value > 0)) fail(kind, "every part is 0, there's no total to split. Use bars");
};

const times = (kind: string, values: (string | number)[], field: string): void => {
  const wrong = values.find((value) => parseTime(String(value)) === null);
  if (wrong !== undefined) fail(kind, `"${clean(String(wrong)).slice(0, 40)}" in ${field} isn't a date I can read. Use 2026-01-31, 2026-01-31 14:00 or 14:00`);
};

const checkMeaning = (spec: Part): void => {
  const labels = "data" in spec ? spec.data.map((entry) => String(entry[0])) : [];
  const picks = "colors" in spec && typeof spec.colors === "object" ? Object.keys(spec.colors) : [];
  let names = labels;
  switch (spec.kind) {
    case "bars":
    case "line":
    case "area":
      checkSeries(spec);
      names = spec.kind === "bars" ? [...labels, ...(spec.series ?? [])] : (spec.series ?? []);
      if (spec.kind !== "bars" && spec.from !== undefined && spec.to !== undefined && spec.from >= spec.to) fail(spec.kind, "\"from\" has to be below \"to\"");
      if (spec.kind !== "bars" && !spec.series && (spec.highlight || picks.length)) fail(spec.kind, "\"highlight\" and \"colors\" go by series name here, and there's no \"series\"");
      break;
    case "donut":
      sums("donut", spec.data.map(([, value]) => value));
      break;
    case "progress":
      for (const [name, value, own] of spec.data) {
        const max = own ?? spec.max ?? 100;
        if (max <= 0) fail("progress", `"${name}" has a maximum of ${max}, it has to be above 0`);
        if (value < 0 || value > max) fail("progress", `"${name}" is ${value} of ${max}. It has to be between 0 and the maximum. Set "max", or give it as a third value in the row`);
      }
      if (spec.style === "ring" && spec.data.length > 4) fail("progress", "rings work for up to 4 values. Leave out \"style\" for bars");
      break;
    case "scatter":
      names = [...labels, ...spec.data.flatMap((entry) => (entry[3] === undefined ? [] : [entry[3]]))];
      if (new Set(spec.data.map((entry) => entry[3] ?? "")).size > seriesCount) fail("scatter", `there are over ${seriesCount} groups. Put the smallest together as "other"`);
      if (spec.data.some((entry) => (entry[4] ?? 0) < 0)) fail("scatter", "a size can't be negative");
      break;
    case "heatmap": {
      const odd = spec.data.findIndex((entry) => entry.length - 1 !== spec.columns.length);
      if (odd >= 0) fail("heatmap", `data[${odd}] has ${spec.data[odd]!.length - 1} values, but there are ${spec.columns.length} columns. Use null for a missing one`);
      if (spec.data.every((entry) => entry.slice(1).every((value) => value === null))) fail("heatmap", "every value is missing, there's nothing to draw");
      return;
    }
    case "calendar": {
      times("calendar", spec.data.map(([at]) => at), "data");
      const all = spec.data.map(([at]) => parseTime(String(at))!);
      if (all.some((at) => at < 1e9)) fail("calendar", "it needs dates like 2026-01-31, not times of day");
      if (Math.max(...all) - Math.min(...all) > 372 * 86_400_000) fail("calendar", "it covers more than a year. Give one year at a time");
      return;
    }
    case "timeline": {
      const all = [...spec.data.flatMap((entry) => [entry[1], ...(entry[2] == null ? [] : [entry[2]])]), ...(spec.now === undefined ? [] : [spec.now])];
      times("timeline", all, "data");
      const clocks = all.filter((value) => /^\d{1,2}:\d\d$/.test(String(value))).length;
      if (clocks && clocks < all.length) fail("timeline", "some times have a date and some don't. Give all of them a date, or none");
      const wrong = clocks ? undefined : spec.data.find((entry) => entry[2] != null && parseTime(String(entry[2]))! < parseTime(String(entry[1]))!);
      if (wrong) fail("timeline", `"${wrong[0]}" ends before it starts`);
      names = [...labels, ...spec.data.flatMap((entry) => (entry[3] === undefined ? [] : [entry[3]]))];
      break;
    }
    case "flow": {
      if (!spec.arrows.length && !spec.boxes?.length) fail("flow", "there are no \"arrows\" and no \"boxes\", there's nothing to draw");
      names = [...new Set([...(spec.boxes ?? []).map(({ name }) => name), ...spec.arrows.flatMap(([from, to]) => [from, to])])];
      if (names.length > 20) fail("flow", `there are ${names.length} boxes, 20 is the most. Split it into two pictures`);
      if (names.some((name) => !name)) fail("flow", "a box has no name");
      const double = spec.boxes?.find((entry, index) => spec.boxes!.findIndex(({ name }) => name === entry.name) !== index);
      if (double) fail("flow", `"${double.name}" is in "boxes" twice`);
      break;
    }
    case "custom":
      if ((spec.svg === undefined) === (spec.html === undefined)) fail("custom", "give either \"svg\" or \"html\"");
      return;
    case "stats":
      return;
    default:
  }
  known(spec.kind, "colors", picks, names);
  if ("highlight" in spec && spec.highlight) known(spec.kind, "highlight", spec.highlight, names);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const readPart = <S extends z.ZodRawShape>(value: Record<string, unknown>, extra: S): Part => {
  const kind = String(value.kind);
  const schema = Object.hasOwn(kinds, kind) ? kinds[kind as keyof typeof kinds] : undefined;
  if (!schema) throw new Error(`${value.kind === undefined ? "The spec has no \"kind\"" : `There's no kind called "${clean(kind).slice(0, 40)}"`}. Use one of: ${kindNames.join(", ")}.`);
  const result = (schema as z.ZodObject<z.ZodRawShape>).extend(extra).safeParse(value);
  if (!result.success) throw new Error(explain(kind, Object.keys({ ...schema.shape, ...extra }), result.error, value));
  const part = result.data as unknown as Part;
  checkMeaning(part);
  return part;
};

const sheetFields = z.strictObject({ kind: z.literal("sheet"), ...look, ...outer, columns: z.union([z.literal(1), z.literal(2)], { error: "is 1 or 2" }).optional(), charts: z.array(z.unknown(), { error: "is a list of specs" }).min(1, "is empty").max(8, "has over 8 charts, split them over two pictures") });

export const readSpec = (value: unknown): Spec => {
  if (!isRecord(value)) throw new Error('A spec is one JSON object, like {"kind": "bars", "data": [["Mon", 12]]}.');
  if (value.kind !== "sheet") return readPart(value, outer) as Spec;
  const result = sheetFields.safeParse(value);
  if (!result.success) throw new Error(explain("sheet", Object.keys(sheetFields.shape), result.error, value));
  return {
    ...result.data,
    charts: result.data.charts.map((chart, index) => {
      if (!isRecord(chart)) return fail("sheet", `charts[${index}] should be a spec of its own`);
      if (chart.kind === "sheet") return fail("sheet", "a sheet can't hold another sheet");
      if ("theme" in chart || "mode" in chart) return fail("sheet", `charts[${index}] has its own theme or mode. Set those on the sheet`);
      const { wide, ...rest } = chart;
      if (wide !== undefined && typeof wide !== "boolean") return fail("sheet", `charts[${index}].wide is true or false`);
      try {
        return { part: readPart(rest, {}), wide: wide === true };
      } catch (error) {
        throw new Error(`charts[${index}]: ${(error as Error).message}`);
      }
    }),
  };
};

export const parseSpec = (json: string): Spec => {
  let value: unknown;
  try {
    value = JSON.parse(json.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`That isn't valid JSON: ${(error as Error).message}`);
  }
  return readSpec(value);
};

export const shapesText = shapeNames.join(", ");
