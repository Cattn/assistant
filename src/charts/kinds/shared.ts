import { type Kit, type LegendEntry, block, legend, line, middle, seriesShapes, text, type } from "../draw.ts";
import { dayText, hasHours, isClock, parseTime } from "../scale.ts";
import { mutedPaint, type Paint, paintOf } from "../theme.ts";

export interface Coloring {
  colors?: "one" | "many" | Record<string, string | number> | undefined;
  highlight?: string[] | undefined;
}

export const ownColor = (kit: Kit, { colors }: Coloring, name: string): Paint | null =>
  typeof colors === "object" && Object.hasOwn(colors, name) ? paintOf(kit.theme, colors[name]!) : null;

export const seriesPaint = (kit: Kit, spec: Coloring, name: string, index: number): Paint =>
  ownColor(kit, spec, name) ?? (spec.highlight && !spec.highlight.includes(name) ? mutedPaint(kit.theme) : kit.theme.series[index % kit.theme.series.length]!);

export const contrastPaint = (kit: Kit): Paint => kit.theme.series[4]!;

const ordinals = /^((jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?( \d{1,4})?|(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?|q[1-4]( \d{2,4})?|(week|day|year|w|d|v) ?\d+(\.\d+)*|[\d.,:/ –-]+(am|pm|h|s|m|k|%|\+)?)$/i;

export const inOrder = (labels: string[]): boolean => labels.length > 1 && labels.every((label) => ordinals.test(label));

export const niceLabels = (labels: string[]): string[] =>
  labels.every((label) => /^\d{4}-\d{1,2}-\d{1,2}$/.test(label) && !isClock(label) && !hasHours(label) && parseTime(label) !== null) ? labels.map((label) => dayText(parseTime(label)!)) : labels;

export const legendFor = (kit: Kit, spec: Coloring, names: string[], width: number, shapes = false): { h: number; svg: string } =>
  legend(kit, names.map((name, index): LegendEntry => ({ name, color: seriesPaint(kit, spec, name, index).bg, ...(shapes ? { shape: seriesShapes[index]! } : { shape: "square" }) })), width);

export const pill = (kit: Kit, x: number, y: number, value: string, fill: string, ink: string, size: number = type.axis): { w: number; h: number; svg: string } => {
  const h = size * 1.72;
  const w = kit.width(value, size, 750) + size * 1.3;
  return { w, h, svg: block(x, y, w, h, fill, h / 2) + text(x + w / 2, y + h / 2 + middle(size), value, { size, weight: 750, fill: ink, anchor: "middle" }) };
};

export const grid = (kit: Kit, x1: number, x2: number, y: number, strong = false): string =>
  line(x1, y, x2, y, strong ? kit.theme.roles.outline : kit.theme.roles.outlineVariant, strong ? 3 : 2);

export interface Spread {
  at: number;
  size: number;
}

export const spread = (wanted: Spread[], from: number, to: number): number[] => {
  const order = wanted.map((entry, index) => ({ ...entry, index })).sort((a, b) => a.at - b.at);
  const tops = order.map((entry) => entry.at - entry.size / 2);
  for (let index = 0; index < order.length; index++) tops[index] = Math.max(tops[index]!, index ? tops[index - 1]! + order[index - 1]!.size : from);
  for (let index = order.length - 1; index >= 0; index--) tops[index] = Math.min(tops[index]!, (index === order.length - 1 ? to : tops[index + 1]!) - order[index]!.size);
  const result: number[] = [];
  order.forEach((entry, index) => (result[entry.index] = tops[index]! + entry.size / 2));
  return result;
};
