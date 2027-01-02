import { block, type Corners, type Drawn, fitted, type Kit, line, lines, middle, n, seriesShapes, shape, type ShapeName, type Space, text, type } from "../draw.ts";
import { formatter } from "../scale.ts";
import type { Compare, Ranking, Stats } from "../spec.ts";
import { mix, mutedPaint, type Paint, paintOf } from "../theme.ts";
import { legendFor, ownColor } from "./shared.ts";

type Direction = "good" | "bad" | "neutral" | undefined;

const toneFor = (kit: Kit, change: number, up: Direction): Paint => {
  const { theme } = kit;
  if (!change || up === "neutral") return { bg: theme.roles.surfaceContainerHighest, on: theme.roles.onSurface };
  return change > 0 === ((up ?? "good") === "good") ? theme.good : theme.bad;
};

const arrow = (cx: number, cy: number, size: number, change: number, color: string): string => {
  const d = Math.sign(change) * size;
  return change ? `<path d="M${n(cx - size)} ${n(cy + d * 0.6)}L${n(cx)} ${n(cy - d * 0.8)}L${n(cx + size)} ${n(cy + d * 0.6)}Z" fill="${color}" stroke="${color}" stroke-width="5" stroke-linejoin="round"/>` : line(cx - size, cy, cx + size, cy, color, 6);
};

const changePill = (kit: Kit, x: number, y: number, words: string, change: number, tone: Paint, size: number = type.axis): { w: number; h: number; svg: string } => {
  const h = size * 1.75;
  const w = kit.width(words, size, 800) + 66;
  return { w, h, svg: block(x, y, w, h, tone.bg, h / 2) + arrow(x + 27, y + h / 2, 8, change, tone.on) + text(x + 46, y + h / 2 + middle(size), words, { size, weight: 800, fill: tone.on }) };
};

const spark = (values: (number | null)[], x: number, y: number, w: number, h: number, color: string, ground: string): string => {
  const known = values.filter((value) => value !== null);
  if (known.length < 2) return "";
  const [low, high] = [Math.min(...known), Math.max(...known)];
  const at = (index: number, value: number): [number, number] => [x + 10 + ((w - 24) * index) / (values.length - 1), y + h - 10 - (high === low ? 0.5 : (value - low) / (high - low)) * (h - 20)];
  let path = "";
  let open = false;
  values.forEach((value, index) => {
    if (value === null) open = false;
    else {
      const [px, py] = at(index, value);
      path += `${open ? "L" : "M"}${n(px)} ${n(py)}`;
      open = true;
    }
  });
  const lastIndex = values.findLastIndex((value) => value !== null);
  const [ex, ey] = at(lastIndex, values[lastIndex]!);
  return `<path d="${path}" fill="none" stroke="${color}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>${shape("cookie9", ex, ey, 13, color, ground, 5)}`;
};

export const cornersIn = (index: number, columns: number, count: number, big: number, small: number, open: { top: boolean; bottom: boolean }): Corners => {
  const row = Math.floor(index / columns);
  const rows = Math.ceil(count / columns);
  const column = index % columns;
  const lastInRow = column === columns - 1 || index === count - 1;
  const [top, bottom] = [row === 0 && open.top, row === rows - 1 && open.bottom];
  return [top && column === 0 ? big : small, top && lastInRow ? big : small, bottom && lastInRow ? big : small, bottom && column === 0 ? big : small];
};

export const drawStats = (kit: Kit, spec: Stats, space: Space, open = { top: true, bottom: true }): Drawn => {
  const { roles } = kit.theme;
  const count = spec.cards.length;
  const wide = space.w >= 700;
  const columns = !wide ? Math.min(count, 2) : count <= 3 ? count : count === 4 ? 2 : count <= 6 ? 3 : 4;
  const rows = Math.ceil(count / columns);
  const gap = 8;
  const pad = columns >= 3 ? 26 : 34;
  const tones: Paint[] = [
    { bg: roles.primary, on: roles.onPrimary }, { bg: roles.tertiaryContainer, on: roles.onTertiaryContainer }, { bg: roles.secondaryContainer, on: roles.onSecondaryContainer },
    { bg: roles.primaryContainer, on: roles.onPrimaryContainer }, { bg: roles.surfaceContainerHighest, on: roles.onSurface }, { bg: roles.tertiary, on: roles.onTertiary },
    { bg: roles.secondaryContainer, on: roles.onSecondaryContainer }, { bg: roles.primaryContainer, on: roles.onPrimaryContainer },
  ];
  const emblems: ShapeName[] = ["cookie9", "clover", "sunny", "cookie", "pentagon", "cookie12", "diamond", "cookie6"];
  const cardsIn = (row: number): number => Math.min(columns, count - row * columns);
  const cells = spec.cards.map((card, index) => {
    const row = Math.floor(index / columns);
    const w = (space.w - (cardsIn(row) - 1) * gap) / cardsIn(row);
    const room = w - 2 * pad;
    const value = typeof card.value === "number" ? formatter([card.value], card)(card.value) : `${card.value}${card.unit ?? ""}`;
    const label = card.label ? fitted(kit, card.label, type.label, 700, room, 2).lines : [];
    const change = card.change === undefined ? null : { words: formatter([Math.abs(card.change)], { unit: card.changeUnit ?? "%" })(Math.abs(card.change)), value: card.change };
    const note = card.note ? fitted(kit, card.note, type.note, 600, room, 2).lines : [];
    return { card, index, row, w, room, value, label, change, note };
  });
  const sizes = [150, 128, 108, 92, 80, 68, 58, 50, 42, 36];
  const most = columns === 1 ? 150 : columns === 2 ? 128 : 92;
  const size = sizes.find((entry) => entry <= most && cells.every(({ value, room }) => kit.width(value, entry, 850) <= room)) ?? 36;
  const rowH = Array.from({ length: rows }, (_, row) => Math.max(...cells.filter((cell) => cell.row === row).map((cell) => 2 * pad - 8 + cell.label.length * type.label * 1.16 + 4 + size * 1.02 + (cell.change ? 62 : 0) + (cell.note.length ? cell.note.length * type.note * 1.2 + 14 : 0) + (cell.card.trend ? 104 : 0))));
  const extra = space.h ? Math.max(0, space.h - rowH.reduce((sum, h) => sum + h, 0) - (rows - 1) * gap) / rows : 0;
  let svg = "";
  cells.forEach(({ card, index, row, w, room, value, label, change, note }) => {
    const x = (index - row * columns) * (w + gap);
    const y = rowH.slice(0, row).reduce((sum, h) => sum + h + extra + gap, 0);
    const h = rowH[row]! + extra;
    const tone = card.color === undefined ? tones[index]! : paintOf(kit.theme, card.color);
    const corners = cornersIn(index, columns, count, 46, 14, open);
    const clip = kit.id();
    const mark = mix(tone.bg, tone.on, 0.09);
    const radius = Math.min(h * 0.42, w * 0.34, 150);
    svg += block(x, y, w, h, tone.bg, corners) + `<clipPath id="${clip}">${block(x, y, w, h, "#000", corners)}</clipPath><g clip-path="url(#${clip})">${shape(emblems[index]!, x + w - radius * 0.55, y + radius * 0.6, radius, mark)}</g>`;
    let at = y + pad - 6;
    svg += lines(x + pad, at + type.label * 0.86, label, { size: type.label, weight: 700, fill: tone.on });
    at += label.length * type.label * 1.16 + 4;
    svg += text(x + pad - size * 0.03, at + size * 0.86, fitted(kit, value, size, 850, room).lines[0]!, { size, weight: 850, fill: tone.on });
    at += size * 1.02;
    if (change) {
      const ink = change.value && card.up !== "neutral" ? toneFor(kit, change.value, card.up).bg : roles.onSurface;
      svg += changePill(kit, x + pad, at + 10, change.words, change.value, { bg: roles.surfaceContainerLowest, on: ink }).svg;
      at += 62;
    }
    svg += lines(x + pad, at + 10 + type.note * 0.86, note, { size: type.note, weight: 600, fill: mix(tone.bg, tone.on, 0.86), leading: 1.2 });
    if (card.trend) svg += spark(card.trend, x + pad - 8, y + h - pad - 78, room + 16, 90, tone.on, tone.bg);
  });
  return { w: space.w, h: rowH.reduce((sum, h) => sum + h + extra + gap, -gap), svg, bare: true };
};

const percentChange = (from: number, to: number): string | null => {
  if (!from || Math.sign(from) !== Math.sign(to || from)) return null;
  const share = Math.abs((to - from) / from) * 100;
  return share >= 1000 ? `${Number((Math.abs(to / from)).toPrecision(2)).toLocaleString("en-US")}×` : `${share > 0 && share < 1 ? "<1" : Math.round(share)}%`;
};

export const drawCompare = (kit: Kit, spec: Compare, space: Space): Drawn => {
  const { roles } = kit.theme;
  const names = spec.series ?? ["before", "after"];
  const format = formatter(spec.data.flatMap(([, a, b]) => [a, b]), spec);
  const old: Paint = mutedPaint(kit.theme);
  const oldMark = mix(kit.ground, roles.onSurfaceVariant, 0.62);
  const differ = (a: number, b: number): string => percentChange(a, b) ?? format(Math.abs(b - a));
  if (spec.data.length === 1) {
    const [label, a, b] = spec.data[0]!;
    const paint = ownColor(kit, spec, label) ?? kit.theme.series[0]!;
    const gap = 8;
    const w = (space.w - gap) / 2;
    const [before, after] = [format(a), format(b)];
    const size = [140, 118, 98, 80, 64, 52, 42].find((entry) => Math.max(kit.width(before, entry, 850), kit.width(after, entry, 850)) <= w - 104) ?? 34;
    const h = size + 118;
    let svg = lines(0, 28, label ? fitted(kit, label, 32, 750, space.w, 2).lines : [], { size: 32, weight: 750, fill: roles.onSurface });
    let y = label ? 52 : 0;
    svg += block(0, y, w, h, old.bg, [46, 14, 14, 46]) + text(36, y + 58, fitted(kit, names[0], type.label, 700, w - 72).lines[0]!, { size: type.label, weight: 700, fill: old.on }) + text(36, y + 76 + size * 0.86, before, { size, weight: 850, fill: old.on })
      + block(w + gap, y, w, h, paint.bg, [14, 46, 46, 14]) + text(w + gap + 66, y + 58, fitted(kit, names[1], type.label, 700, w - 102).lines[0]!, { size: type.label, weight: 700, fill: paint.on }) + text(w + gap + 66, y + 76 + size * 0.86, after, { size, weight: 850, fill: paint.on })
      + shape("cookie9", w + gap / 2, y + h / 2, 42, roles.tertiaryContainer, kit.ground, 14)
      + `<path d="M${n(w + gap / 2 - 15)} ${n(y + h / 2)}h28m-12 -13l13 13l-13 13" fill="none" stroke="${roles.onTertiaryContainer}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`;
    y += h + 24;
    const change = changePill(kit, 0, y, differ(a, b), b - a, toneFor(kit, b - a, spec.up), 32);
    svg += change.svg;
    if (a >= 0 && b >= 0 && Math.max(a, b) > 0) {
      const from = change.w + 24;
      const unit = (space.w - from) / Math.max(a, b);
      svg += block(from, y + 2, a * unit, 22, old.bg, 11) + block(from, y + 32, b * unit, 22, paint.bg, 11);
    }
    return { w: space.w, h: y + change.h, svg };
  }
  const head = legendFor(kit, { colors: { [names[0]]: oldMark, [names[1]]: spec.data.some(([label]) => ownColor(kit, spec, label)) ? roles.onSurface : kit.theme.series[0]!.bg } }, names, space.w, true);
  const rows = spec.data.length;
  const [rowH, size] = rows <= 5 ? [94, 28] : rows <= 9 ? [78, 27] : [66, 25];
  const deltas = spec.data.map(([, a, b]) => differ(a, b));
  const deltaW = Math.max(...deltas.map((words) => kit.width(words, type.axis, 800))) + 66;
  const labels = spec.data.map(([label]) => fitted(kit, label, size, 700, space.w * 0.27, 2));
  const left = Math.max(...labels.map((entry) => entry.w)) + 30;
  const all = spec.data.flatMap(([, a, b]) => [a, b]);
  const [min, max] = [Math.min(0, ...all), Math.max(0, ...all)];
  const valueW = Math.max(...all.map((value) => kit.width(format(value), size, 820)));
  const from = left + (min < 0 ? valueW + 24 : 0);
  const plot = space.w - from - deltaW - 24 - valueW - 36;
  const at = (value: number): number => from + ((value - min) / (max - min || 1)) * plot;
  const afterBeside = spec.data.every(([, a, b]) => b >= a || at(b) - 32 - kit.width(format(b), size, 820) >= left - 14);
  let svg = head.svg;
  const top = head.h + 20;
  spec.data.forEach(([label, a, b], index) => {
    const y = top + index * rowH;
    const cy = y + rowH / 2;
    const strong = !spec.highlight || spec.highlight.includes(label);
    const paint = ownColor(kit, spec, label) ?? (strong ? kit.theme.series[0]! : { bg: mix(kit.ground, kit.theme.series[0]!.bg, 0.45), on: roles.onSurface });
    const count = labels[index]!.lines.length;
    if (index) svg += line(0, y, space.w, y, roles.outlineVariant, 2);
    svg += labels[index]!.lines.map((words, row) => text(0, cy + middle(size) + (row - (count - 1) / 2) * size * 1.12, words, { size, weight: 700, fill: strong ? roles.onSurface : roles.onSurfaceVariant })).join("");
    if (a !== b) svg += line(at(a), cy, at(b), cy, mix(kit.ground, paint.bg, 0.5), 12);
    svg += shape(seriesShapes[1]!, at(b), cy, 19, paint.bg, kit.ground) + shape(seriesShapes[0]!, at(a), cy, 12, oldMark, kit.ground);
    const right = b >= a;
    const [beforeX, afterX] = right ? [at(a) - 26, at(b) + 32] : [at(a) + 26, at(b) - 32];
    const roomBefore = right ? beforeX - kit.width(format(a), size - 3, 650) >= left - 14 : beforeX + kit.width(format(a), size - 3, 650) <= space.w - deltaW - 10;
    if (roomBefore) svg += text(beforeX, cy + middle(size - 3), format(a), { size: size - 3, weight: 650, fill: roles.onSurfaceVariant, anchor: right ? "end" : "start", halo: kit.ground });
    if (afterBeside) svg += text(afterX, cy + middle(size), format(b), { size, weight: 820, fill: roles.onSurface, anchor: right ? "start" : "end", halo: kit.ground });
    else svg += text(at(b), cy - 26, format(b), { size: size - 2, weight: 820, fill: roles.onSurface, anchor: "middle", halo: kit.ground });
    const change = changePill(kit, 0, 0, deltas[index]!, b - a, toneFor(kit, b - a, spec.up));
    svg += changePill(kit, space.w - change.w, cy - change.h / 2, deltas[index]!, b - a, toneFor(kit, b - a, spec.up)).svg;
  });
  return { w: space.w, h: top + rows * rowH - 6, svg };
};

export const drawRanking = (kit: Kit, spec: Ranking, space: Space, open = { top: true, bottom: true }): Drawn => {
  const { roles } = kit.theme;
  const data = spec.sort === false ? spec.data : spec.data.toSorted((a, b) => b[1] - a[1]);
  const format = formatter(data.map(([, value]) => value), spec);
  const count = data.length;
  const [rowH, size] = count <= 5 ? [106, 32] : count <= 8 ? [88, 29] : [72, 27];
  const gap = 6;
  const badges: ShapeName[] = ["sunny", "cookie9", "cookie6", "cookie"];
  const most = Math.max(...data.map(([, value]) => value), 0);
  const bars = data.every(([, value]) => value >= 0) && most > 0;
  const podium: Paint[] = [{ bg: roles.primary, on: roles.onPrimary }, { bg: roles.primaryContainer, on: roles.onPrimaryContainer }, { bg: roles.secondaryContainer, on: roles.onSecondaryContainer }];
  let svg = "";
  let place = 0;
  data.forEach(([label, value, note], index) => {
    if (!index || value !== data[index - 1]![1]) place = index + 1;
    const y = index * (rowH + gap);
    const own = ownColor(kit, spec, label);
    const tone = own ?? (spec.highlight ? (spec.highlight.includes(label) ? podium[0]! : { bg: roles.surfaceContainerHigh, on: roles.onSurface }) : (podium[place - 1] ?? { bg: roles.surfaceContainerHigh, on: roles.onSurface }));
    const badge = mix(tone.bg, tone.on, 0.16);
    const words = format(value);
    const valueSize = size + 8;
    const valueW = kit.width(words, valueSize, 850);
    const x = 108;
    const right = space.w - 32;
    const room = right - valueW - 26 - x;
    const name = fitted(kit, label, size, 750, note ? room * 0.62 : room).lines[0] ?? "";
    const nameW = kit.width(name, size, 750);
    const cy = y + rowH / 2;
    const lift = bars ? 11 : 0;
    svg += block(0, y, space.w, rowH, tone.bg, cornersIn(index, 1, count, 46, 14, open))
      + shape(badges[Math.min(place - 1, 3)]!, 58, cy, rowH * 0.33, badge) + text(58, cy + middle(size), String(place), { size, weight: 850, fill: tone.on, anchor: "middle" })
      + text(x, cy + middle(size) - lift, name, { size, weight: 750, fill: tone.on })
      + (note ? text(x + nameW + 16, cy + middle(type.note) - lift + 1, fitted(kit, note, type.note, 600, room - nameW - 16).lines[0]!, { size: type.note, weight: 600, fill: mix(tone.bg, tone.on, 0.8) }) : "")
      + text(right, cy + middle(valueSize), words, { size: valueSize, weight: 850, fill: tone.on, anchor: "end" });
    if (bars) {
      const full = room;
      const by = cy + size * 0.42 + (rowH > 90 ? 8 : 3);
      svg += block(x, by, full, 10, badge, 5) + block(x, by, (value / most) * full, 10, tone.on, 5);
    }
  });
  return { w: space.w, h: count * (rowH + gap) - gap, svg, bare: true };
};
