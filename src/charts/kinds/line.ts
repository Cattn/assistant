import { block, type Drawn, fitted, type Kit, line, middle, move, n, seriesShapes, shape, type Space, text, type } from "../draw.ts";
import { formatter, hasHours, niceAxis, parseTime, timeTicks } from "../scale.ts";
import type { Line } from "../spec.ts";
import { mix } from "../theme.ts";
import { grid, legendFor, pill, seriesPaint, spread } from "./shared.ts";

interface Across {
  at: number[];
  from: number;
  to: number;
  ticks: (most: number) => { at: number; label: string }[];
  find: (value: string | number) => number | null;
}

const acrossFor = (spec: Line): Across => {
  const raw = spec.data.map(([x]) => x);
  if (raw.every((x) => typeof x === "number")) {
    const [from, to] = [Math.min(...raw), Math.max(...raw)];
    const years = raw.every((x) => Number.isInteger(x) && x >= 1000 && x <= 2200);
    const format = (value: number): string => (years ? String(value) : formatter([from, to, value])(value));
    return {
      at: raw, from, to, find: (value) => (Number.isFinite(Number(value)) ? Number(value) : null),
      ticks: (most) => (from === to ? [{ at: from, label: format(from) }] : niceAxis(from, to, Math.min(most, 7), true).ticks.filter((tick) => !years || Number.isInteger(tick)).map((at) => ({ at, label: format(at) }))),
    };
  }
  const times = raw.map((x) => parseTime(String(x)));
  if (times.every((x) => x !== null)) {
    const [from, to] = [Math.min(...times), Math.max(...times)];
    const dated = !raw.some((x) => hasHours(String(x)));
    return {
      at: times, from, to, find: (value) => parseTime(String(value)),
      ticks: (most) => {
        const ticks = timeTicks(from, to, most, dated);
        return ticks.length > 1 ? ticks : timeTicks(from, to, most * 2, dated).slice(0, Math.max(1, most));
      },
    };
  }
  const names = raw.map(String);
  return {
    at: names.map((_, index) => index), from: 0, to: names.length - 1,
    find: (value) => (names.includes(String(value)) ? names.indexOf(String(value)) : null),
    ticks: (most) => {
      const stride = Math.max(1, Math.ceil(names.length / Math.max(1, most)));
      return names.flatMap((label, at) => (at % stride ? [] : [{ at, label }]));
    },
  };
};

type Point = { x: number; y: number; value: number };

const runs = (points: (Point | null)[]): Point[][] => points.reduce<Point[][]>((so, point, index) => {
  if (point && index && points[index - 1]) so.at(-1)!.push(point);
  else if (point) so.push([point]);
  return so;
}, []);

const route = (points: Point[]): string => points.map(({ x, y }) => `${n(x)} ${n(y)}`).join("L");

export const drawLine = (kit: Kit, spec: Line, space: Space): Drawn => {
  const { roles } = kit.theme;
  const names = spec.series ?? [""];
  const area = spec.kind === "area" || spec.stacked;
  const across = acrossFor(spec);
  const order = across.at.map((_, index) => index).sort((a, b) => across.at[a]! - across.at[b]!);
  const xs = order.map((index) => across.at[index]!);
  const table = order.map((index) => spec.data[index]!.slice(1) as (number | null)[]);
  const values = table.flat().filter((value) => value !== null);
  const paints = names.map((name, index) => seriesPaint(kit, spec, name, index));
  const tops = spec.stacked ? table.map((entry) => entry.reduce<number>((sum, value) => sum + (value ?? 0), 0)) : values;
  const reach = [...tops, ...(spec.goal ? [spec.goal.value] : [])];
  let [low, high] = [Math.min(...reach), Math.max(...reach)];
  if (area || (low > 0 && low < high * 0.45)) low = Math.min(0, low);
  if (area || (high < 0 && high > low * 0.45)) high = Math.max(0, high);
  if (spec.from !== undefined) low = spec.from;
  if (spec.to !== undefined) high = spec.to;
  if (low > high) throw new Error("\"from\" and \"to\" leave out every value.");
  const narrow = space.w < 600;
  const axis = niceAxis(low, high, 4);
  if (spec.from !== undefined) axis.min = spec.from;
  if (spec.to !== undefined) axis.max = spec.to;
  axis.ticks = axis.ticks.filter((tick) => tick >= axis.min && tick <= axis.max);
  const outside = tops.some((value) => value < axis.min || value > axis.max);
  if (outside) kit.problem("some values are outside \"from\" and \"to\", so they leave the plot. Widen the range.");
  const tickFormat = formatter(axis.ticks, { unit: spec.unit });
  const format = formatter(values, spec);

  const ends = names.map((_, index) => table.findLastIndex((entry) => entry[index] !== null));
  const direct = !spec.stacked && !narrow && names.length <= 6;
  const endSize = 29;
  const tail = names.map((name, index) => ({ value: ends[index]! < 0 ? "" : format(table[ends[index]!]![index]!), name }));
  const nameRoom = space.w * 0.24;
  const tailNames = tail.map(({ name }) => (direct && name ? fitted(kit, name, type.axis, 650, nameRoom, 2).lines : []));
  const right = direct ? 34 + Math.max(...tail.map(({ value }, index) => Math.max(kit.width(value, endSize, 850), ...tailNames[index]!.map((entry) => kit.width(entry, type.axis, 650))))) : 14;
  const head = names.length > 1 && !direct ? legendFor(kit, spec, names, space.w, !spec.stacked) : { h: 0, svg: "" };
  const left = Math.max(0, ...axis.ticks.map((tick) => kit.width(tickFormat(tick), type.axis, 600))) + 30;
  const plot = space.w - left - right;
  const at = (x: number): number => left + (across.to === across.from ? plot / 2 : ((x - across.from) / (across.to - across.from)) * plot);

  const events = (spec.events ?? []).flatMap(([when, name]) => {
    const found = across.find(when);
    if (found === null || found < across.from || found > across.to) {
      kit.problem(`the event "${name}" is at ${String(when)}, which isn't on this chart. Use a time or label between the first and the last.`);
      return [];
    }
    return [{ x: at(found), name: fitted(kit, name, type.axis, 750, space.w * 0.6).lines[0]! }];
  }).sort((a, b) => a.x - b.x);
  let y = head.h ? head.h + 22 : 0;
  const rowEnds: number[] = [];
  const flags = events.map((event) => {
    const w = pill(kit, 0, 0, event.name, "", "").w;
    const x = Math.min(Math.max(0, event.x - 24), space.w - w);
    let lane = rowEnds.findIndex((end) => end + 8 <= x);
    if (lane < 0) lane = rowEnds.push(0) - 1;
    rowEnds[lane] = x + w;
    return { ...event, left: x, lane };
  });
  const flagTop = y;
  if (rowEnds.length) y += rowEnds.length * 50 + 14;
  const under = spec.xLabel ? 40 : 0;
  const foot = 18 + type.axis + under;
  const height = Math.max(200, (space.h ?? 500) - y - foot);
  const up = (value: number): number => y + height - ((value - axis.min) / (axis.max - axis.min)) * height;

  let back = "";
  for (const tick of axis.ticks) back += grid(kit, left, left + plot, up(tick), tick === 0 && axis.min < 0) + text(left - 28, up(tick) + middle(type.axis), tickFormat(tick), { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "end" });
  const most = Math.max(2, Math.floor(plot / 130));
  let edge = -Infinity;
  let ticks = across.ticks(most);
  const widest = Math.max(...ticks.map(({ label }) => kit.width(label, type.axis, 600)));
  if (ticks.length > 1 && widest + 24 > plot / ticks.length) ticks = across.ticks(Math.max(1, Math.floor(plot / (widest + 30))));
  for (const { at: tick, label } of ticks) {
    const shown = fitted(kit, label, type.axis, 600, Math.max(120, plot / ticks.length - 10)).lines[0]!;
    const half = kit.width(shown, type.axis, 600) / 2;
    const x = Math.min(Math.max(at(tick), half), space.w - half);
    if (x - half < edge + 16) continue;
    edge = x + half;
    back += line(at(tick), y + height, at(tick), y + height + 8, roles.outline, 3) + text(x, y + height + 18 + type.axis * 0.8, shown, { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "middle" });
  }
  if (spec.xLabel) back += text(left + plot / 2, y + height + foot - 6, fitted(kit, spec.xLabel, type.axis, 600, space.w).lines[0]!, { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "middle" });

  let bodies = "";
  let front = "";
  if (spec.goal) {
    const words = fitted(kit, `${spec.goal.label ?? "goal"} ${format(spec.goal.value)}`, type.axis, 750, plot - 30).lines[0]!;
    const gy = up(spec.goal.value);
    front += line(left, gy, left + plot, gy, roles.tertiary, 4, "2 10");
    const w = pill(kit, 0, 0, words, "", "").w;
    const heightAt = (index: number, x: number): number | null => {
      const row = xs.findIndex((when, entry) => entry > 0 && at(when) >= x);
      const [a, b] = row < 0 ? [null, null] : [table[row - 1]![index], table[row]![index]];
      if (a == null || b == null) return null;
      const [x1, x2] = [at(xs[row - 1]!), at(xs[row]!)];
      return up(a + (x2 === x1 ? 0 : ((x - x1) / (x2 - x1)) * (b - a)));
    };
    const crowd = (x: number, top: number): number => names.reduce((sum, _, index) => sum + Array.from({ length: 16 }, (_, step) => heightAt(index, x + (w * step) / 15)).filter((height) => height !== null && Math.abs(height - (top + 21)) < 36).length, 0);
    const spots = Array.from({ length: 9 }, (_, step) => left + 12 + ((plot - w - 36) * step) / 8).flatMap((x) => [gy - 50, gy + 8].filter((top) => top >= y && top + 43 <= y + height).map((top) => ({ x, top })));
    const spot = spots.sort((a, b) => crowd(a.x, a.top) - crowd(b.x, b.top))[0] ?? { x: left + 12, top: gy - 50 };
    front += pill(kit, spot.x, spot.top, words, roles.tertiaryContainer, roles.onTertiaryContainer).svg;
  }
  if (spec.stacked) {
    const sums = table.map(() => 0);
    names.forEach((_, index) => {
      const lower = xs.map((x, row) => ({ x: at(x), y: up(sums[row]!), value: 0 }));
      table.forEach((entry, row) => (sums[row]! += entry[index] ?? 0));
      const upper = xs.map((x, row) => ({ x: at(x), y: up(sums[row]!), value: 0 }));
      bodies += `<path d="M${route(upper)}L${route(lower.toReversed())}Z" fill="${paints[index]!.bg}" stroke="${kit.ground}" stroke-width="3" stroke-linejoin="round"/>`;
    });
  } else names.forEach((name, index) => {
    const faded = Boolean(spec.highlight && !spec.highlight.includes(name));
    const color = faded ? mix(kit.ground, roles.onSurfaceVariant, 0.45) : paints[index]!.bg;
    const points = table.map((entry, row): Point | null => (entry[index] === null || entry[index] === undefined ? null : { x: at(xs[row]!), y: up(entry[index]), value: entry[index] }));
    const parts = runs(points);
    for (const part of parts) {
      if (area && part.length > 1) bodies += `<path d="M${n(part[0]!.x)} ${n(up(0))}L${route(part)}L${n(part.at(-1)!.x)} ${n(up(0))}Z" fill="${color}" fill-opacity="${names.length === 1 ? 0.28 : 0.18}"/>`;
      if (part.length > 1) front += `<path d="M${route(part)}" fill="none" stroke="${color}" stroke-width="${faded ? 5 : 8}" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    const known = points.filter((point) => point !== null);
    const dots = known.length <= 14 && names.length <= 3 ? known : parts.filter((part) => part.length === 1).flat();
    for (const point of dots) front += shape(seriesShapes[index]!, point.x, point.y, faded ? 6 : 9, color, kit.ground);
    const last = known.at(-1);
    if (last) front += shape(names.length > 1 ? seriesShapes[index]! : "cookie9", last.x, last.y, faded ? 10 : 16, color, kit.ground, 6);
  });

  let writing = "";
  if (direct) {
    const sizes = tailNames.map((entry, index) => (tail[index]!.value ? endSize * 1.05 + entry.length * type.axis * 1.12 + 8 : 0));
    const wanted = names.map((_, index) => ({ at: ends[index]! < 0 ? y : up(table[ends[index]!]![index]!), size: sizes[index]! }));
    const placed = spread(wanted, y - 18, Math.max(y + height + 24, y - 18 + sizes.reduce((sum, size) => sum + size, 0)));
    names.forEach((name, index) => {
      if (ends[index]! < 0) {
        kit.problem(`"${name}" has no values at all, so it isn't on the chart.`);
        return;
      }
      const strong = !spec.highlight || spec.highlight.includes(name);
      const x = left + plot + 34;
      const top = placed[index]! - sizes[index]! / 2 + 4;
      const endX = at(xs[ends[index]!]!);
      if (Math.abs(placed[index]! - wanted[index]!.at) > 20 || endX < left + plot - 4) back += line(endX, wanted[index]!.at, x - 8, placed[index]!, mix(kit.ground, paints[index]!.bg, 0.55), 3);
      writing += text(x, top + endSize * 0.8, tail[index]!.value, { size: endSize, weight: 850, fill: strong ? roles.onSurface : roles.onSurfaceVariant });
      tailNames[index]!.forEach((words, row) => (writing += text(x, top + endSize * 1.05 + type.axis * (0.82 + row * 1.12), words, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant })));
    });
  }
  let marks = "";
  for (const flag of flags) {
    const top = flagTop + flag.lane * 50;
    marks += block(flag.x - 2, top + 20, 4, y + height - top - 20, roles.tertiary, 2);
    writing += pill(kit, flag.left, top, flag.name, roles.tertiaryContainer, roles.onTertiaryContainer).svg;
  }
  return { w: space.w, h: y + height + foot, svg: move(0, 0, head.svg + back + bodies + marks + front + writing) };
};
