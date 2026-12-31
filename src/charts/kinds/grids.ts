import { block, type Drawn, fitted, type Kit, middle, shape, type Space, text, type, wrap } from "../draw.ts";
import { day, formatter, parseTime } from "../scale.ts";
import type { Calendar, Heatmap } from "../spec.ts";
import { contrast, inkOn, mix } from "../theme.ts";
import { contrastPaint } from "./shared.ts";

interface Shade {
  color: (value: number) => string;
  share: (value: number) => number;
  low: number;
  high: number;
}

const shades = (kit: Kit, values: number[]): Shade => {
  const { roles } = kit.theme;
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const empty = roles.surfaceContainerHighest;
  const most = Math.max(Math.abs(low), Math.abs(high)) || 1;
  if (low < 0 && high > 0) return { low: -most, high: most, share: (value) => Math.abs(value) / most, color: (value) => mix(empty, value < 0 ? contrastPaint(kit).bg : roles.primary, Math.abs(value) / most) };
  const from = low >= 0 && low < high * 0.5 ? 0 : high <= 0 && high > low * 0.5 ? low : low;
  const to = high <= 0 && high > low * 0.5 ? 0 : high;
  const share = (value: number): number => (to === from ? 1 : (value - from) / (to - from));
  return { low: from, high: to, share, color: (value) => mix(empty, roles.primary, 0.08 + 0.92 * share(value)) };
};

const scaleBar = (kit: Kit, shade: Shade, format: (value: number) => string, right: number, y: number): string => {
  const { roles } = kit.theme;
  const steps = 7;
  const cell = 34;
  const [low, high] = [format(shade.low), format(shade.high)];
  const highW = kit.width(high, type.axis, 650);
  const from = right - highW - 14 - steps * (cell + 4);
  const style = { size: type.axis, weight: 650, fill: roles.onSurfaceVariant };
  return Array.from({ length: steps }, (_, index) => {
    const value = shade.low + ((shade.high - shade.low) * index) / (steps - 1);
    return block(from + index * (cell + 4), y, cell, 26, shade.color(value), index === 0 ? [13, 5, 5, 13] : index === steps - 1 ? [5, 13, 13, 5] : 5);
  }).join("") + text(from - 12, y + 13 + middle(type.axis), low, { ...style, anchor: "end" }) + text(right, y + 13 + middle(type.axis), high, { ...style, anchor: "end" });
};

const inkFor = (kit: Kit, fill: string): string => {
  const [light, dark] = [kit.theme.roles.onSurface, inkOn(fill)];
  return contrast(light, fill) >= 5 ? light : dark;
};

export const drawHeatmap = (kit: Kit, spec: Heatmap, space: Space): Drawn => {
  const { roles } = kit.theme;
  const values = spec.data.flatMap(([, ...entry]) => entry).filter((value) => value !== null);
  const shade = shades(kit, values);
  const format = formatter(values, spec);
  const rowNames = spec.data.map(([label]) => fitted(kit, label, type.axis + 1, 650, space.w * 0.3));
  const left = Math.max(...rowNames.map((entry) => entry.w)) + 18;
  const count = spec.columns.length;
  const pitch = (space.w - left) / count;
  const gap = pitch > 60 ? 6 : pitch > 24 ? 4 : 2;
  const cellW = pitch - gap;
  const cellH = Math.min(Math.max(30, spec.data.length > 14 ? 34 : 40), 200) > cellW ? Math.max(28, Math.min(cellW, 40)) : Math.min(cellW, spec.data.length <= 5 ? 84 : spec.data.length <= 8 ? 64 : 46);
  const size = [30, 27, 24, 22].find((entry) => entry * 1.15 <= cellH && values.every((value) => kit.width(format(value), entry, 750) + 10 <= cellW));
  const show = spec.values !== false && size !== undefined;
  if (spec.values && !size) kit.problem("the numbers don't fit in the cells, so they were left out. Use fewer columns.");
  let svg = "";
  const widest = Math.max(...spec.columns.map((name) => kit.width(name, type.axis, 650)));
  const wrapped = widest + 8 > pitch ? spec.columns.map((name) => wrap(kit, name, type.axis, 650, pitch - 8, 2)) : null;
  const twoLines = wrapped?.every((entry, index) => !entry.cut && entry.lines.join(" ") === spec.columns[index]);
  const stride = twoLines ? 1 : Math.ceil((widest + 12) / pitch);
  if (stride > 1 && count <= 12) kit.problem("not every column name fits. Shorten them.");
  const top = twoLines ? 66 : 38;
  spec.columns.forEach((name, index) => {
    if (index % stride) return;
    const x = left + pitch * index + cellW / 2;
    const half = kit.width(name, type.axis, 650) / 2;
    const parts = twoLines ? wrapped![index]!.lines : [name];
    parts.forEach((part, at) => (svg += text(twoLines ? x : Math.min(Math.max(x, half), space.w - half), top - 16 - (parts.length - 1 - at) * type.axis * 1.1, part, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant, anchor: "middle" })));
  });
  const best = Math.max(...values);
  spec.data.forEach(([, ...entry], row) => {
    const y = top + row * (cellH + gap);
    svg += text(left - 18, y + cellH / 2 + middle(type.axis + 1), rowNames[row]!.lines[0] ?? "", { size: type.axis + 1, weight: 650, fill: roles.onSurface, anchor: "end" });
    entry.forEach((value, column) => {
      const x = left + column * pitch;
      if (value === null) {
        svg += shape("circle", x + cellW / 2, y + cellH / 2, Math.min(5, cellW / 6), roles.outlineVariant);
        return;
      }
      const fill = shade.color(value);
      const round = Math.min(cellW, cellH) / 2;
      svg += block(x, y, cellW, cellH, fill, value === best && best > 0 ? round : Math.max(Math.min(6, round), round * (0.2 + 0.4 * shade.share(value))));
      if (show) svg += text(x + cellW / 2, y + cellH / 2 + middle(size), format(value), { size, weight: 750, fill: inkFor(kit, fill), anchor: "middle" });
    });
  });
  let h = top + spec.data.length * (cellH + gap) - gap;
  if (!show) {
    svg += scaleBar(kit, shade, format, space.w, h + 24);
    h += 50;
  }
  return { w: space.w, h, svg };
};

const monthName = (at: number): string => new Date(at).toLocaleString("en-US", { month: "short", timeZone: "UTC" });

export const drawCalendar = (kit: Kit, spec: Calendar, space: Space): Drawn => {
  const { roles } = kit.theme;
  const found = new Map<number, number>();
  for (const [at, value] of spec.data) {
    const key = Math.floor(parseTime(String(at))! / day);
    found.set(key, (found.get(key) ?? 0) + value);
  }
  const values = [...found.values()];
  const shade = shades(kit, values);
  const format = formatter(values, spec);
  const [first, last] = [Math.min(...found.keys()), Math.max(...found.keys())];
  const weekday = (key: number): number => (((key + 4) % 7) + 7) % 7;
  const start = first - weekday(first);
  const weeks = Math.floor((last - start) / 7) + 1;
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const best = Math.max(...values);
  let svg = "";
  if (weeks <= 7) {
    const left = kit.width("Sep 30", type.axis, 650) + 18;
    const pitch = (space.w - left) / 7;
    const [cellW, cellH] = [pitch - 8, Math.min(pitch - 8, weeks <= 5 ? 76 : 64)];
    names.forEach((name, index) => (svg += text(left + pitch * index + cellW / 2, 22, name, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant, anchor: "middle" })));
    for (let key = first; key <= last; key++) {
      const week = Math.floor((key - start) / 7);
      const [x, y] = [left + weekday(key) * pitch, 40 + week * (cellH + 8)];
      const value = found.get(key);
      const fill = value === undefined ? roles.surfaceContainerHigh : shade.color(value);
      svg += block(x, y, cellW, cellH, fill, value !== undefined && value === best && best > 0 ? cellH / 2 : 14 + 10 * (value === undefined ? 0 : shade.share(value)));
      const shown = value === undefined ? "" : format(value);
      const size = [32, 28, 24, 22].find((entry) => kit.width(shown, entry, 800) + 12 <= cellW);
      if (size) svg += text(x + cellW / 2, y + cellH / 2 + middle(size), shown, { size, weight: 800, fill: inkFor(kit, fill), anchor: "middle" });
      else kit.problem("the numbers don't fit in the days. Use a shorter unit, or put it in the subtitle.");
      if (key === first || weekday(key) === 0) svg += text(0, y + cellH / 2 + middle(type.axis), `${monthName(key * day)} ${new Date(key * day).getUTCDate()}`, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant });
    }
    return { w: space.w, h: 40 + weeks * (cellH + 8) - 8, svg };
  }
  const left = kit.width("Mon", type.axis, 650) + 16;
  const pitch = Math.min((space.w - left) / weeks, 56);
  const gap = pitch > 30 ? 5 : 3;
  const cell = pitch - gap;
  const tall = Math.max(cell, 28);
  [1, 3, 5].forEach((index) => (svg += text(0, 40 + index * (tall + gap) + tall / 2 + middle(type.axis), names[index]!, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant })));
  let edge = -Infinity;
  for (let key = first; key <= last; key++) {
    const week = Math.floor((key - start) / 7);
    const [x, y] = [left + week * pitch, 40 + weekday(key) * (tall + gap)];
    const value = found.get(key);
    const round = Math.min(cell, tall) / 2;
    svg += block(x, y, cell, tall, value === undefined ? roles.surfaceContainerHigh : shade.color(value), value !== undefined && value === best && best > 0 ? round : round * (0.35 + 0.4 * (value === undefined ? 0 : shade.share(value))));
    if (new Date(key * day).getUTCDate() === 1 || key === first) {
      const name = monthName(key * day);
      const w = kit.width(name, type.axis, 650);
      const soon = key === first && new Date((key + 14) * day).getUTCMonth() !== new Date(key * day).getUTCMonth();
      if (x > edge && !soon && x + w <= space.w) {
        svg += text(x, 22, name, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant });
        edge = x + w + 14;
      }
    }
  }
  const h = 40 + 7 * (tall + gap) - gap;
  return { w: space.w, h: h + 50, svg: svg + scaleBar(kit, shade, format, Math.min(space.w, Math.max(520, left + weeks * pitch - gap)), h + 24) };
};
