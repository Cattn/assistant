import { type Drawn, fitted, type Kit, line, middle, shape, seriesShapes, type Space, text, type } from "../draw.ts";
import { formatter, niceAxis } from "../scale.ts";
import type { Scatter } from "../spec.ts";
import { grid, legendFor, seriesPaint } from "./shared.ts";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const touches = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const drawScatter = (kit: Kit, spec: Scatter, space: Space): Drawn => {
  const { roles } = kit.theme;
  const groups = [...new Set(spec.data.map((entry) => entry[3] ?? ""))];
  const named = groups.some(Boolean);
  const groupPick = spec.highlight?.filter((name) => groups.includes(name));
  const labelPick = new Set(spec.highlight?.filter((name) => spec.data.some(([label]) => label === name)));
  const paints = groups.map((name, index) => seriesPaint(kit, { colors: spec.colors, highlight: groupPick?.length ? groupPick : undefined }, name || "other", index));
  const xs = spec.data.map((entry) => entry[1]);
  const ys = spec.data.map((entry) => entry[2]);
  const axisOf = (values: number[], count: number) => {
    const [low, high] = [Math.min(...values), Math.max(...values)];
    return niceAxis(low > 0 && low < high * 0.35 ? 0 : low, high < 0 && high > low * 0.35 ? 0 : high, count);
  };
  const [xAxis, yAxis] = [axisOf(xs, space.w < 600 ? 3 : 6), axisOf(ys, 4)];
  const xFormat = formatter(xAxis.ticks, { unit: spec.xUnit });
  const yFormat = formatter(yAxis.ticks, { unit: spec.yUnit });
  const head = named ? legendFor(kit, { colors: spec.colors, highlight: groupPick?.length ? groupPick : undefined }, groups.map((name) => name || "other"), space.w, true) : { h: 0, svg: "" };
  let y0 = head.h ? head.h + 22 : 0;
  let svg = head.svg;
  if (spec.yLabel) {
    svg += text(0, y0 + 22, fitted(kit, spec.yLabel, type.axis, 700, space.w).lines[0]!, { size: type.axis, weight: 700, fill: roles.onSurfaceVariant });
    y0 += 52;
  } else y0 += 10;
  const left = Math.max(...yAxis.ticks.map((tick) => kit.width(yFormat(tick), type.axis, 600))) + 18;
  const lastHalf = kit.width(xFormat(xAxis.ticks.at(-1)!), type.axis, 600) / 2;
  const plot = space.w - left - Math.max(14, lastHalf);
  const foot = 18 + type.axis + (spec.xLabel ? 40 : 0);
  const height = Math.max(240, (space.h ?? 540) - y0 - foot);
  const at = (value: number): number => left + ((value - xAxis.min) / (xAxis.max - xAxis.min)) * plot;
  const up = (value: number): number => y0 + height - ((value - yAxis.min) / (yAxis.max - yAxis.min)) * height;
  for (const tick of yAxis.ticks) svg += grid(kit, left, left + plot, up(tick)) + text(left - 18, up(tick) + middle(type.axis), yFormat(tick), { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "end" });
  const widest = Math.max(...xAxis.ticks.map((tick) => kit.width(xFormat(tick), type.axis, 600)));
  const stride = Math.ceil((widest + 16) / (plot / Math.max(1, xAxis.ticks.length - 1)));
  xAxis.ticks.forEach((tick, index) => {
    svg += line(at(tick), y0, at(tick), y0 + height, roles.outlineVariant, 2);
    if (index % stride === 0) svg += text(at(tick), y0 + height + 18 + type.axis * 0.8, xFormat(tick), { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "middle" });
  });
  if (spec.xLabel) svg += text(left + plot, y0 + height + foot - 6, fitted(kit, spec.xLabel, type.axis, 700, plot).lines[0]!, { size: type.axis, weight: 700, fill: roles.onSurfaceVariant, anchor: "end" });
  const largest = Math.max(0, ...spec.data.map((entry) => entry[4] ?? 0));
  const base = spec.data.length > 200 ? 8 : spec.data.length > 60 ? 11 : 15;
  const dots = spec.data.map(([label, x, y, group, size], index) => ({ label, index, group: groups.indexOf(group ?? ""), x: at(x), y: up(y), r: size === undefined || !largest ? base : 46 * Math.sqrt(size / largest), picked: labelPick.has(label) }));
  const faded = labelPick.size > 0;
  for (const dot of dots.toSorted((a, b) => Number(a.picked) - Number(b.picked) || b.r - a.r)) {
    if (!dot.r) continue;
    const paint = faded && !dot.picked ? kit.theme.roles.outline : paints[dot.group]!.bg;
    svg += shape(named ? seriesShapes[dot.group]! : "circle", dot.x, dot.y, dot.picked && largest === 0 ? dot.r * 1.4 : dot.r, paint, kit.ground, 4);
  }
  const mode = spec.labels ?? (labelPick.size ? "highlight" : spec.data.length <= 15 ? "all" : "none");
  const taken: Box[] = dots.map((dot) => ({ x: dot.x - dot.r, y: dot.y - dot.r, w: dot.r * 2, h: dot.r * 2 }));
  const missed: string[] = [];
  for (const dot of dots.toSorted((a, b) => Number(b.picked) - Number(a.picked))) {
    if (!dot.label || mode === "none" || (mode === "highlight" && !dot.picked)) continue;
    const size = dot.picked ? 28 : 24;
    const weight = dot.picked ? 800 : 650;
    const shown = fitted(kit, dot.label, size, weight, space.w * 0.4).lines[0]!;
    const [w, h] = [kit.width(shown, size, weight), size];
    const far = dot.r * (dot.picked ? 1.4 : 1) + 9;
    const spots: Box[] = [
      { x: dot.x + far, y: dot.y - h / 2, w, h }, { x: dot.x - far - w, y: dot.y - h / 2, w, h },
      { x: dot.x - w / 2, y: dot.y - far - h, w, h }, { x: dot.x - w / 2, y: dot.y + far, w, h },
      { x: dot.x + far * 0.7, y: dot.y - far * 0.7 - h, w, h }, { x: dot.x - far * 0.7 - w, y: dot.y - far * 0.7 - h, w, h },
      { x: dot.x + far * 0.7, y: dot.y + far * 0.7, w, h }, { x: dot.x - far * 0.7 - w, y: dot.y + far * 0.7, w, h },
    ];
    const spot = spots.find((box) => box.x >= left + 4 && box.x + w <= space.w && box.y >= y0 - 14 && box.y + h <= y0 + height + 4 && !taken.some((other, index) => index !== dot.index && touches({ x: box.x - 3, y: box.y - 1, w: w + 6, h: h + 2 }, other)));
    if (!spot) {
      missed.push(dot.label);
      continue;
    }
    taken.push(spot);
    svg += text(spot.x, spot.y + h * 0.84, shown, { size, weight, fill: dot.picked || !faded ? roles.onSurface : roles.onSurfaceVariant, halo: kit.ground });
  }
  if (missed.length) kit.problem(`there was no room for ${missed.length === 1 ? `the label "${missed[0]!.slice(0, 40)}"` : `${missed.length} labels`}. Name the points that matter in "highlight" and set "labels" to "highlight".`);
  return { w: space.w, h: y0 + height + foot, svg };
};
