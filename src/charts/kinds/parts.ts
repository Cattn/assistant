import { block, centered, type Drawn, fitted, type Kit, lines, middle, move, n, shape, type Space, text, type } from "../draw.ts";
import { formatter } from "../scale.ts";
import type { Donut, Progress } from "../spec.ts";
import { mix, type Paint } from "../theme.ts";
import { seriesPaint } from "./shared.ts";

const point = (cx: number, cy: number, radius: number, angle: number): string => `${n(cx + radius * Math.sin(angle))} ${n(cy - radius * Math.cos(angle))}`;

const slice = (cx: number, cy: number, inner: number, outer: number, from: number, to: number, fill: string, gap = 6): string => {
  const span = to - from;
  const middleRadius = (inner + outer) / 2;
  if (span >= 2 * Math.PI - 1e-6) return `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(middleRadius)}" fill="none" stroke="${fill}" stroke-width="${n(outer - inner)}"/>`;
  const space = Math.min(gap, span * inner * 0.2);
  let round = 14;
  const turn = (radius: number): number => Math.asin(Math.min(1, (space / 2 + round) / radius));
  while (round > 0.5 && turn(inner + round) * 2 > span * 0.9) round *= 0.8;
  if (round <= 0.5) round = 0;
  const [a, b] = [turn(inner + round), turn(outer - round)];
  const big = (offset: number): number => (span - 2 * offset > Math.PI ? 1 : 0);
  const path = `M${point(cx, cy, outer - round, from + b)}A${n(outer - round)} ${n(outer - round)} 0 ${big(b)} 1 ${point(cx, cy, outer - round, to - b)}L${point(cx, cy, inner + round, to - a)}A${n(inner + round)} ${n(inner + round)} 0 ${big(a)} 0 ${point(cx, cy, inner + round, from + a)}Z`;
  return `<path d="${path}" fill="${fill}"${round ? ` stroke="${fill}" stroke-width="${n(round * 2)}" stroke-linejoin="round"` : ""}/>`;
};

const shareText = (value: number, sum: number): string => {
  const share = (value / sum) * 100;
  if (value > 0 && share < 1) return "<1%";
  if (value < sum && share > 99) return ">99%";
  return `${Math.round(share)}%`;
};

interface Row {
  label: string;
  value: string;
  share: string;
  paint: Paint;
  strong: boolean;
}

const list = (kit: Kit, rows: Row[], x: number, w: number, cy: number): { h: number; svg: string } => {
  const { roles } = kit.theme;
  const h = rows.length <= 5 ? 72 : 60;
  const size = 28;
  const shareW = Math.max(...rows.map(({ share }) => kit.width(share, size, 850)));
  const valueW = Math.max(...rows.map(({ value }) => kit.width(value, 25, 600)));
  const roomy = w - 66 - shareW - valueW - 62 > 150;
  const top = cy - (rows.length * (h + 6) - 6) / 2;
  let svg = "";
  rows.forEach((row, index) => {
    const y = top + index * (h + 6);
    const [first, last] = [index === 0 ? 28 : 10, index === rows.length - 1 ? 28 : 10];
    const label = fitted(kit, row.label, size - 1, row.strong ? 700 : 600, w - 66 - shareW - 40 - (roomy ? valueW + 22 : 0)).lines;
    svg += block(x, y, w, h, roles.surfaceContainerHighest, [first, first, last, last])
      + shape("square", x + 36, y + h / 2, 13, row.paint.bg)
      + centered(x + 64, y + h / 2, label, { size: size - 1, weight: row.strong ? 700 : 600, fill: roles.onSurface })
      + (roomy ? text(x + w - 24 - shareW - 22, y + h / 2 + middle(25), row.value, { size: 25, weight: 600, fill: roles.onSurfaceVariant, anchor: "end" }) : "")
      + text(x + w - 24, y + h / 2 + middle(size), row.share, { size, weight: 850, fill: roles.onSurface, anchor: "end" });
  });
  return { h: rows.length * (h + 6) - 6, svg };
};

export const drawDonut = (kit: Kit, spec: Donut, space: Space): Drawn => {
  const { roles } = kit.theme;
  const sum = spec.data.reduce((so, [, value]) => so + value, 0);
  const format = formatter([...spec.data.map(([, value]) => value), sum], spec);
  const rows = spec.data.map(([label, value], index): Row => ({ label, value: format(value), share: shareText(value, sum), paint: seriesPaint(kit, spec, label, index), strong: Boolean(spec.highlight?.includes(label)) }));
  const rowH = rows.length <= 5 ? 72 : 60;
  const listH = rows.length * (rowH + 6) - 6;
  if (spec.style === "bar") {
    const h = 130;
    let svg = "";
    let at = 0;
    const shown = spec.data.map(([, value], index) => ({ value, index })).filter(({ value }) => value > 0);
    shown.forEach(({ value, index }, order) => {
      const w = (value / sum) * space.w;
      const inset = Math.min(6, w * 0.2) / 2;
      const [first, last] = [order === 0, order === shown.length - 1];
      const [x, wide] = [at + (first ? 0 : inset), w - (first ? 0 : inset) - (last ? 0 : inset)];
      svg += block(x, 0, wide, h, rows[index]!.paint.bg, [first ? 44 : 14, last ? 44 : 14, last ? 44 : 14, first ? 44 : 14]);
      const size = [44, 36, 28].find((entry) => kit.width(rows[index]!.share, entry, 850) + 28 <= wide);
      if (size) svg += text(x + wide / 2, h / 2 + middle(size), rows[index]!.share, { size, weight: 850, fill: rows[index]!.paint.on, anchor: "middle" });
      at += w;
    });
    const under = list(kit, rows, 0, space.w, h + 26 + listH / 2);
    return { w: space.w, h: h + 26 + under.h, svg: svg + under.svg };
  }
  const beside = space.w >= 700;
  const size = beside ? Math.max(410, Math.min(470, listH)) : Math.min(space.w, 380);
  const [outer, inner] = [size / 2, size / 2 - size * 0.17];
  const [cx, cy] = [beside ? outer : space.w / 2, beside ? Math.max(size, listH) / 2 : outer];
  let angle = 0;
  let svg = "";
  spec.data.forEach(([, value], index) => {
    const next = angle + (value / sum) * 2 * Math.PI;
    if (value > 0) svg += slice(cx, cy, inner, outer, angle, next, rows[index]!.paint.bg);
    angle = next;
  });
  const core = inner - 18;
  const words = spec.center ?? format(sum);
  const centerSize = [76, 66, 56, 46, 38, 30].find((entry) => kit.width(words, entry, 850) <= core * 1.62) ?? 26;
  const label = fitted(kit, spec.centerLabel ?? (spec.center ? "" : "total"), 25, 650, core * 1.4).lines;
  svg += shape("cookie12", cx, cy, core * 0.97, roles.primaryContainer)
    + text(cx, cy + (label.length ? middle(centerSize) - 14 : middle(centerSize)), fitted(kit, words, centerSize, 850, core * 1.7).lines[0]!, { size: centerSize, weight: 850, fill: roles.onPrimaryContainer, anchor: "middle" })
    + lines(cx, cy + centerSize * 0.36 + 20, label, { size: 25, weight: 650, fill: roles.onPrimaryContainer, anchor: "middle" });
  if (beside) return { w: space.w, h: Math.max(size, listH), svg: svg + list(kit, rows, size + 44, space.w - size - 44, cy).svg };
  return { w: space.w, h: size + 24 + listH, svg: svg + list(kit, rows, 0, space.w, size + 24 + listH / 2).svg };
};

const wave = (x: number, cy: number, w: number, thick: number, color: string): string => {
  if (w <= 0) return "";
  if (w <= thick * 1.6) return block(x, cy - thick / 2, w, thick, color, thick / 2);
  const [from, to] = [x + thick / 2, x + w - thick / 2];
  const points: string[] = [];
  const swing = (at: number): number => 11 * Math.sin(((at - from) / 78) * 2 * Math.PI) * Math.min(1, (at - from) / 26, (to - at) / 26);
  for (let at = from; at < to; at += 3) points.push(`${n(at)} ${n(cy + swing(at))}`);
  points.push(`${n(to)} ${n(cy)}`);
  return `<path d="M${points.join("L")}" fill="none" stroke="${color}" stroke-width="${thick}" stroke-linecap="round" stroke-linejoin="round"/>`;
};

const ringWave = (cx: number, cy: number, radius: number, share: number, thick: number, color: string, track: string): string => {
  const cap = thick / 2 / radius;
  const full = 2 * Math.PI;
  const to = share * full;
  const waves = Math.max(8, Math.round((full * radius) / 62));
  let svg = "";
  if (share >= 1) {
    const points = Array.from({ length: 360 }, (_, index) => point(cx, cy, radius + 6 * Math.sin((index / 360) * full * waves), (index / 360) * full));
    return `<path d="M${points.join("L")}Z" fill="none" stroke="${color}" stroke-width="${thick}" stroke-linejoin="round"/>`;
  }
  const gap = share > 0 ? cap + 12 / radius : 0;
  const [a, b] = share > 0 ? [to + gap, full - gap] : [0, full - 1e-4];
  if (b > a) svg += `<path d="M${point(cx, cy, radius, a)}A${n(radius)} ${n(radius)} 0 ${b - a > Math.PI ? 1 : 0} 1 ${point(cx, cy, radius, b)}" fill="none" stroke="${track}" stroke-width="${thick}" stroke-linecap="round"/>`;
  if (share <= 0) return svg;
  const [start, end] = [cap, to - cap];
  if (end <= start) return svg + slice(cx, cy, radius - thick / 2, radius + thick / 2, 0, to, color, 0);
  const points: string[] = [];
  for (let at = start; at < end; at += 0.015) points.push(point(cx, cy, radius + 6 * Math.sin(((at - start) / full) * full * waves) * Math.min(1, (at - start) / 0.12, (end - at) / 0.12), at));
  points.push(point(cx, cy, radius, end));
  return `${svg}<path d="M${points.join("L")}" fill="none" stroke="${color}" stroke-width="${thick}" stroke-linecap="round" stroke-linejoin="round"/>`;
};

export const drawProgress = (kit: Kit, spec: Progress, space: Space): Drawn => {
  const { roles } = kit.theme;
  const rows = spec.data.map(([label, value, own], index) => {
    const max = own ?? spec.max ?? 100;
    const percent = own === undefined && spec.max === undefined;
    const format = formatter([value], { ...spec, unit: spec.unit ?? (percent ? "%" : "") });
    const paint = seriesPaint(kit, spec, label, spec.colors === "one" ? 0 : index);
    return { label, share: value / max, percent, paint, done: percent ? format(value) : shareText(value, max), detail: percent ? "" : `${format(value)} of ${format(max)}`, strong: !spec.highlight || spec.highlight.includes(label) };
  });
  const trackOf = (paint: Paint): string => mix(kit.ground, paint.bg, 0.26);
  if (spec.style === "ring") {
    const across = space.w < 600 ? Math.min(2, rows.length) : rows.length;
    const cell = space.w / across;
    const radius = Math.min(cell / 2 - 34, 165);
    const thick = radius > 120 ? 26 : 20;
    const labelled = rows.map(({ label }) => fitted(kit, label, type.label, 700, cell - 20, 2).lines);
    const low = Math.max(...labelled.map((entry) => entry.length)) * type.label * 1.16 + (rows.some(({ detail }) => detail) ? 34 : 0);
    const cellH = 2 * radius + 52 + low + 18;
    const svg = rows.map((row, index) => {
      const cx = cell * ((index % across) + 0.5);
      const cy = Math.floor(index / across) * (cellH + 16) + radius + 20;
      const size = [84, 70, 58, 48, 40, 32].find((entry) => kit.width(row.done, entry, 850) <= radius * 1.45) ?? 26;
      const under = cy + radius + 32;
      return ringWave(cx, cy, radius, row.share, thick, row.paint.bg, trackOf(row.paint))
        + text(cx, cy + middle(size), row.done, { size, weight: 850, fill: roles.onSurface, anchor: "middle" })
        + lines(cx, under + type.label * 0.9, labelled[index]!, { size: type.label, weight: 700, fill: roles.onSurface, anchor: "middle" })
        + (row.detail ? text(cx, under + labelled[index]!.length * type.label * 1.16 + 25, fitted(kit, row.detail, type.axis, 600, cell - 10).lines[0]!, { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "middle" }) : "");
    }).join("");
    return { w: space.w, h: Math.ceil(rows.length / across) * (cellH + 16) - 16, svg };
  }
  const [size, big, step] = rows.length <= 5 ? [31, 46, 120] : rows.length <= 7 ? [28, 36, 102] : [26, 30, 90];
  let svg = "";
  rows.forEach((row, index) => {
    const y = index * step;
    const doneW = kit.width(row.done, big, 850);
    const detail = row.detail && space.w >= 600 ? row.detail : "";
    const detailW = detail ? kit.width(detail, type.axis, 600) + 20 : 0;
    const label = fitted(kit, row.label, size, 700, space.w - doneW - detailW - 24).lines[0]!;
    const baseline = y + big * 0.82;
    const cy = baseline + 37;
    const thick = 20;
    const w = row.share * space.w;
    svg += text(0, baseline, label, { size, weight: 700, fill: row.strong ? roles.onSurface : roles.onSurfaceVariant })
      + text(space.w - doneW - 18, baseline, detail, { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "end" })
      + text(space.w, baseline, row.done, { size: big, weight: 850, fill: row.strong ? roles.onSurface : roles.onSurfaceVariant, anchor: "end" });
    const from = w > 0 ? w + 12 : 0;
    if (space.w - from > 2) svg += block(from, cy - thick / 2, space.w - from, thick, trackOf(row.paint), [w > 0 ? 6 : thick / 2, thick / 2, thick / 2, w > 0 ? 6 : thick / 2]);
    if (space.w - from > thick * 1.5) svg += shape("circle", space.w - thick / 2, cy, 4, row.paint.bg);
    svg += wave(0, cy, w, thick, row.paint.bg);
  });
  return { w: space.w, h: (rows.length - 1) * step + big * 0.82 + 37 + 22, svg: move(0, 0, svg) };
};

