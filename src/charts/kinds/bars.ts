import { block, centered, type Corners, type Drawn, fitted, type Kit, line, middle, move, n, type Space, text, type, wrap, type Wrapped } from "../draw.ts";
import { type Axis, formatter, niceAxis } from "../scale.ts";
import type { Bars } from "../spec.ts";
import { mutedPaint, type Paint } from "../theme.ts";
import { contrastPaint, grid, inOrder, legendFor, niceLabels, ownColor, pill, seriesPaint } from "./shared.ts";

interface Entry {
  label: string;
  values: (number | null)[];
  paints: Paint[];
  strong: boolean;
}

interface Setup {
  kit: Kit;
  spec: Bars;
  entries: Entry[];
  names: string[];
  format: (value: number) => string;
}

interface Tip {
  length: number;
  room: number;
}

const total = (values: (number | null)[]): number => values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
const sideSum = (values: (number | null)[], sign: 1 | -1): number => values.reduce<number>((sum, value) => sum + (value !== null && Math.sign(value) === sign ? Math.abs(value) : 0), 0);

const setup = (kit: Kit, spec: Bars): Setup => {
  const names = spec.series ?? [];
  const many = names.length > 1;
  const labels = spec.data.map(([label]) => label);
  const colorful = spec.colors === "many";
  const shown = niceLabels(labels);
  const entries = spec.data.map(([label, ...values], index): Entry => {
    const strong = !spec.highlight || spec.highlight.includes(label) || names.some((name) => spec.highlight!.includes(name));
    const single = (value: number | null): Paint => {
      const own = ownColor(kit, spec, label);
      if (own) return own;
      if (!strong) return mutedPaint(kit.theme);
      if (colorful) return kit.theme.series[index % kit.theme.series.length]!;
      return (value ?? 0) < 0 ? contrastPaint(kit) : kit.theme.series[0]!;
    };
    const picked = spec.highlight?.some((name) => names.includes(name)) ? spec.highlight : undefined;
    const paints = values.map((value, at) => (many ? (ownColor(kit, spec, label) ?? (strong ? seriesPaint(kit, { colors: spec.colors, highlight: picked }, names[at]!, at) : mutedPaint(kit.theme))) : single(value)));
    return { label: shown[index]!, values, paints, strong };
  });
  if (spec.sort) entries.sort((a, b) => total(b.values) - total(a.values));
  const all = entries.flatMap(({ values }) => values).filter((value) => value !== null);
  const written = spec.stacked ? [...all, ...entries.map(({ values }) => total(values))] : all;
  return { kit, spec, entries, names, format: formatter([...written, ...(spec.goal ? [spec.goal.value] : [])], spec) };
};

const scaleFor = (space: number, plus: Tip[], less: Tip[]): { unit: number; zero: number } => {
  const rights = [{ length: 0, room: 0 }, ...plus];
  const lefts = [{ length: 0, room: 0 }, ...less];
  let unit = Infinity;
  for (const right of rights) for (const left of lefts) if (right.length + left.length > 0) unit = Math.min(unit, (space - right.room - left.room) / (right.length + left.length));
  if (!Number.isFinite(unit)) unit = 0;
  return { unit, zero: Math.max(...lefts.map((tip) => tip.length * unit + tip.room)) };
};

const gapFor = (length: number): number => Math.min(4, length * 0.15);

const sumText = ({ entries, format }: Setup, values: (number | null)[]): string => `${entries.some((entry) => sideSum(entry.values, 1) && sideSum(entry.values, -1)) ? "net " : ""}${format(total(values))}`;

const warnShort = ({ kit, entries }: Setup, unit: number): void => {
  const hidden = entries.filter(({ values }) => values.some((value) => value && Math.abs(value) * unit < 0.75));
  if (hidden.length) kit.problem(`${hidden.length === 1 ? `the bar for "${hidden[0]!.label.slice(0, 40)}" is` : `${hidden.length} bars are`} too short to see next to the biggest one. That's true to the numbers, but if it matters, leave out the biggest or use "ranking".`);
};

const goalText = (setup: Setup): string => (setup.spec.goal ? `${setup.spec.goal.label ?? "goal"} ${setup.format(setup.spec.goal.value)}` : "");

const across = (made: Setup, space: Space): Drawn => {
  const { kit, spec, entries, names, format } = made;
  const { roles } = kit.theme;
  const count = entries.length;
  const lanes = names.length > 1 && !spec.stacked ? names.length : 1;
  const [thick, gap, size] = count <= 5 ? [70, 14, 31] : count <= 8 ? [58, 12, 30] : count <= 12 ? [46, 10, 28] : count <= 20 ? [36, 8, 26] : [32, 6, 24];
  const bar = lanes > 1 ? Math.max(30, thick * (lanes === 2 ? 0.62 : 0.5)) : thick;
  const band = lanes * bar + (lanes - 1) * 4;
  const between = lanes > 1 ? 24 : gap;
  const valueSize = lanes > 1 ? 26 : size + 2;
  const widest = Math.max(...entries.map(({ label, strong }) => kit.width(label, size, strong ? 750 : 600)));
  const most = space.w * (space.w < 600 ? 0.42 : 0.37);
  const tall = band >= size * 2.3;
  const wrapped = entries.map(({ label, strong }) => wrap(kit, label, size, strong ? 750 : 600, most, tall ? 2 : 1));
  const above = widest > most && wrapped.some((entry) => entry.cut) && count <= 12;
  const labels: Wrapped[] = above ? entries.map(({ label, strong }) => fitted(kit, label, size, strong ? 750 : 600, space.w, 2)) : entries.map(({ label, strong }) => fitted(kit, label, size, strong ? 750 : 600, most, tall ? 2 : 1));
  const left = above ? 0 : Math.max(...labels.map((entry) => entry.w)) + 24;
  const plot = space.w - left;
  const tip = (value: string): number => kit.width(value, valueSize, 820) + 16;
  const plus: Tip[] = [];
  const less: Tip[] = [];
  for (const { values } of entries) {
    if (spec.stacked) {
      plus.push({ length: sideSum(values, 1), room: tip(sumText(made, values)) });
      less.push({ length: sideSum(values, -1), room: 0 });
    } else for (const value of values) {
      if (value === null) plus.push({ length: 0, room: tip("no data") });
      else (value < 0 ? less : plus).push({ length: Math.abs(value), room: tip(format(value)) });
    }
  }
  if (spec.goal) (spec.goal.value < 0 ? less : plus).push({ length: Math.abs(spec.goal.value), room: 4 });
  const { unit, zero } = scaleFor(plot, plus, less);
  const x0 = left + zero;
  warnShort(made, unit);
  const top = names.length > 1 ? legendFor(kit, spec, names, space.w) : { h: 0, svg: "" };
  let y = top.h ? top.h + 26 : 0;
  const goalAt = y;
  if (spec.goal) y += 60;
  const start = y;
  let bodies = "";
  let writing = "";
  entries.forEach((entry, index) => {
    const ink = entry.strong ? roles.onSurface : roles.onSurfaceVariant;
    const style = { size, weight: entry.strong ? 750 : 600, fill: ink };
    if (above) {
      writing += labels[index]!.lines.map((words, at) => text(0, y + size * (0.86 + at * 1.16), words, style)).join("");
      y += labels[index]!.lines.length * size * 1.16 + 6;
    } else writing += centered(left - 24, y + band / 2, labels[index]!.lines, { ...style, anchor: "end" });
    if (spec.stacked) {
      let [plusAt, lessAt] = [x0, x0];
      const parts = entry.values.map((value, at) => ({ value: value ?? 0, at })).filter(({ value }) => value !== 0);
      const [last, first] = [parts.findLast(({ value }) => value > 0)?.at, parts.findLast(({ value }) => value < 0)?.at];
      for (const { value, at } of parts) {
        const w = Math.abs(value) * unit;
        const x = value > 0 ? plusAt : lessAt - w;
        const inset = gapFor(w) / 2;
        const end = bar / 2.4;
        const corners: Corners = value > 0 ? [plusAt === x0 ? 12 : 6, at === last ? end : 6, at === last ? end : 6, plusAt === x0 ? 12 : 6] : [at === first ? end : 6, 6, 6, at === first ? end : 6];
        const startInset = x === x0 ? 0 : inset;
        const endInset = at === last || x + w === x0 ? 0 : inset;
        bodies += block(x + startInset, y, w - startInset - endInset, bar, entry.paints[at]!.bg, corners);
        const shown = format(value);
        if (kit.width(shown, 24, 750) + 20 <= w) writing += text(x + w / 2, y + bar / 2 + middle(24), shown, { size: 24, weight: 750, fill: entry.paints[at]!.on, anchor: "middle" });
        if (value > 0) plusAt += w;
        else lessAt -= w;
      }
      const missing = entry.values.every((value) => value === null);
      writing += text(plusAt + 16, y + bar / 2 + middle(valueSize), missing ? "no data" : sumText(made, entry.values), { size: missing ? size : valueSize, weight: missing ? 500 : 820, fill: missing ? roles.onSurfaceVariant : ink, halo: kit.ground });
    } else entry.values.forEach((value, lane) => {
      const at = y + lane * (bar + 4);
      if (value === null) {
        writing += text(x0 + 16, at + bar / 2 + middle(size), "no data", { size: Math.min(size, bar * 0.8), weight: 500, fill: roles.onSurfaceVariant, halo: kit.ground });
        return;
      }
      const w = Math.abs(value) * unit;
      const end = entry.strong ? bar / 2 : bar / 3.2;
      const base = Math.min(12, bar / 4);
      bodies += value < 0 ? block(x0 - w, at, w, bar, entry.paints[lane]!.bg, [end, base, base, end]) : block(x0, at, w, bar, entry.paints[lane]!.bg, [base, end, end, base]);
      writing += text(value < 0 ? x0 - w - 14 : x0 + w + 16, at + bar / 2 + middle(valueSize), format(value), { size: valueSize, weight: 820, fill: ink, anchor: value < 0 ? "end" : "start", halo: kit.ground });
    });
    y += band + between;
  });
  y -= between;
  const needsZero = less.some(({ length }) => length > 0) || entries.some(({ values }) => values.some((value) => !value));
  let marks = needsZero ? line(x0, start - 4, x0, y + 4, roles.outline, 3) : "";
  if (spec.goal) {
    const at = x0 + spec.goal.value * unit;
    const words = fitted(kit, goalText(made), type.axis, 750, space.w - 40).lines[0]!;
    const flag = pill(kit, 0, goalAt, words, roles.tertiaryContainer, roles.onTertiaryContainer);
    marks += line(at, goalAt + flag.h, at, y + 4, roles.tertiary, 4, "2 10") + move(Math.min(Math.max(0, at - flag.w / 2), space.w - flag.w), 0, flag.svg);
  }
  return { w: space.w, h: y, svg: top.svg + bodies + marks + writing };
};

const fits = (kit: Kit, labels: string[], slot: number): Wrapped[] | null => {
  const wrapped = labels.map((label) => wrap(kit, label, type.axis, 650, slot - 10, 2));
  return wrapped.some((entry, index) => entry.cut || entry.lines.join(" ") !== labels[index]) ? null : wrapped;
};

const upright = (made: Setup, space: Space, ordered: boolean): Drawn | null => {
  const { kit, spec, entries, names, format } = made;
  const { roles } = kit.theme;
  const count = entries.length;
  const lanes = names.length > 1 && !spec.stacked ? names.length : 1;
  const words = fitted(kit, goalText(made), type.axis, 750, space.w * 0.4).lines[0] ?? "";
  const flag = spec.goal ? pill(kit, 0, 0, words, roles.tertiaryContainer, roles.onTertiaryContainer) : null;
  const right = flag ? flag.w + 10 : 0;
  const top = names.length > 1 ? legendFor(kit, spec, names, space.w) : { h: 0, svg: "" };
  const written = entries.flatMap(({ values }) => (spec.stacked ? [values.every((value) => value === null) ? "–" : sumText(made, values)] : values.map((value) => (value === null ? "–" : format(value)))));
  const roomy = (space.w - right) / count;
  const laneRoom = lanes > 1 ? (roomy * 0.84) / lanes : roomy - 6;
  const valueSize = [34, 30, 27, 24].find((size) => written.every((value) => kit.width(value, size, 820) <= laneRoom));
  const highs = entries.map(({ values }) => (spec.stacked ? sideSum(values, 1) : Math.max(0, ...values.map((value) => value ?? 0))));
  const lows = entries.map(({ values }) => (spec.stacked ? sideSum(values, -1) : Math.max(0, ...values.map((value) => -(value ?? 0)))));
  const goalHigh = Math.max(0, spec.goal?.value ?? 0);
  const goalLow = Math.max(0, -(spec.goal?.value ?? 0));
  const axis: Axis | null = valueSize ? null : niceAxis(-Math.max(goalLow, ...lows), Math.max(goalHigh, ...highs));
  const tickFormat = axis ? formatter(axis.ticks, { unit: spec.unit }) : format;
  const left = axis ? Math.max(...axis.ticks.map((tick) => kit.width(tickFormat(tick), type.axis, 600))) + 16 : 0;
  const plot = space.w - left - right;
  const slot = plot / count;
  const names2 = entries.map(({ label }) => label);
  const labels = fits(kit, names2, slot);
  if (!labels && !ordered) return null;
  const lineCount = labels ? Math.max(...labels.map((entry) => entry.lines.length)) : 1;
  const foot = 18 + lineCount * type.axis * 1.16;
  const height = Math.max(220, (space.h ?? 470) - (top.h ? top.h + 26 : 0) - foot);
  const y0 = top.h ? top.h + 26 : 0;
  const tip = valueSize ? valueSize * 1.12 : 0;
  const { unit, zero } = axis
    ? { unit: height / (axis.max - axis.min), zero: (0 - axis.min) * (height / (axis.max - axis.min)) }
    : scaleFor(height, [...highs.map((length) => ({ length, room: tip })), { length: goalHigh, room: 24 }], [...lows.map((length) => ({ length, room: length ? tip : 0 })), { length: goalLow, room: goalLow ? 24 : 0 }]);
  const base = y0 + height - zero;
  warnShort(made, unit);
  let back = "";
  if (axis) for (const tick of axis.ticks) {
    const at = base - tick * unit;
    back += grid(kit, left, left + plot, at, tick === 0) + text(left - 16, at + middle(type.axis), tickFormat(tick), { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "end" });
  } else back += grid(kit, left, left + plot, base, true);
  let bodies = "";
  let writing = "";
  const group = Math.min(slot * (count > 14 ? 0.86 : 0.8), 190 * (lanes > 1 ? 1.6 : 1));
  const wide = (group - (lanes - 1) * 4) / lanes;
  entries.forEach((entry, index) => {
    const x = left + slot * (index + 0.5) - group / 2;
    const ink = entry.strong ? roles.onSurface : roles.onSurfaceVariant;
    const put = (cx: number, value: number | null, high: number, low: number): void => {
      if (!valueSize) return;
      const under = value !== null && value < 0;
      writing += text(cx, under ? base + low * unit + valueSize * 0.98 : base - high * unit - valueSize * 0.32, value === null ? "–" : spec.stacked ? sumText(made, [value]) : format(value), { size: valueSize, weight: value === null ? 500 : 820, fill: value === null ? roles.onSurfaceVariant : ink, anchor: "middle", halo: kit.ground });
    };
    if (spec.stacked) {
      let [plusAt, lessAt] = [base, base];
      const parts = entry.values.map((value, at) => ({ value: value ?? 0, at })).filter(({ value }) => value !== 0);
      const [last, lowest] = [parts.findLast(({ value }) => value > 0)?.at, parts.findLast(({ value }) => value < 0)?.at];
      for (const { value, at } of parts) {
        const h = Math.abs(value) * unit;
        const y = value > 0 ? plusAt - h : lessAt;
        const inset = gapFor(h) / 2;
        const end = Math.min(group / 2, 30);
        const outer = value > 0 ? at === last : at === lowest;
        const corners: Corners = value > 0 ? [outer ? end : 6, outer ? end : 6, 6, 6] : [6, 6, outer ? end : 6, outer ? end : 6];
        const nearBase = value > 0 ? plusAt === base : lessAt === base;
        const [startInset, endInset] = value > 0 ? [outer ? 0 : inset, nearBase ? 0 : inset] : [nearBase ? 0 : inset, outer ? 0 : inset];
        bodies += block(x, y + startInset, group, h - startInset - endInset, entry.paints[at]!.bg, corners);
        const shown = format(value);
        if (valueSize && h >= 34 && kit.width(shown, 23, 750) + 12 <= group) writing += text(x + group / 2, y + h / 2 + middle(23), shown, { size: 23, weight: 750, fill: entry.paints[at]!.on, anchor: "middle" });
        if (value > 0) plusAt -= h;
        else lessAt += h;
      }
      put(x + group / 2, entry.values.every((value) => value === null) ? null : total(entry.values), highs[index]!, lows[index]!);
    } else entry.values.forEach((value, lane) => {
      const bx = x + lane * (wide + 4);
      const h = Math.abs(value ?? 0) * unit;
      const end = entry.strong ? Math.min(wide / 2, 44) : Math.min(wide / 3.2, 22);
      const near = Math.min(10, wide / 5);
      if (value) bodies += value > 0 ? block(bx, base - h, wide, h, entry.paints[lane]!.bg, [end, end, near, near]) : block(bx, base, wide, h, entry.paints[lane]!.bg, [near, near, end, end]);
      put(bx + wide / 2, value, Math.max(0, value ?? 0), Math.max(0, -(value ?? 0)));
    });
  });
  const labelTop = y0 + height + 18;
  if (labels) labels.forEach((entry, index) => {
    writing += entry.lines.map((words, at) => text(left + slot * (index + 0.5), labelTop + type.axis * (0.82 + at * 1.16), words, { size: type.axis, weight: entries[index]!.strong && spec.highlight ? 800 : 650, fill: entries[index]!.strong ? roles.onSurface : roles.onSurfaceVariant, anchor: "middle" })).join("");
  });
  else {
    const widest = Math.max(...names2.map((label) => kit.width(label, type.axis, 650)));
    const stride = Math.max(1, Math.ceil((widest + 20) / slot));
    names2.forEach((label, index) => {
      if (index % stride) return;
      const half = kit.width(label, type.axis, 650) / 2;
      writing += text(Math.min(Math.max(half, left + slot * (index + 0.5)), space.w - half), labelTop + type.axis * 0.82, label, { size: type.axis, weight: 650, fill: roles.onSurfaceVariant, anchor: "middle" });
    });
  }
  let marks = "";
  if (flag && spec.goal) {
    const at = base - spec.goal.value * unit;
    marks = line(left, at, left + plot, at, roles.tertiary, 4, "2 10") + move(left + plot + 10, Math.min(Math.max(0, at - flag.h / 2), y0 + height - flag.h), flag.svg);
  }
  return { w: space.w, h: Number(n(y0 + height + foot)), svg: top.svg + back + bodies + marks + writing };
};

export const drawBars = (kit: Kit, spec: Bars, space: Space): Drawn => {
  const made = setup(kit, spec);
  const ordered = inOrder(spec.data.map(([label]) => label));
  if (spec.direction === "horizontal" || (spec.direction === undefined && !ordered)) return across(made, space);
  const drawn = upright(made, space, ordered);
  if (drawn) return drawn;
  if (spec.direction) kit.problem("the labels don't fit under upright bars, so they were turned sideways. Shorten the labels to keep them upright.");
  return across(made, space);
};
