import { block, type Corners, type Custom, type Drawn, fitted, type Kit, lines, move, shape, type ShapeName, type Space, type, wrap } from "./draw.ts";
import { drawBars } from "./kinds/bars.ts";
import { drawCompare, drawRanking, drawStats } from "./kinds/cards.ts";
import { drawFlow } from "./kinds/flow.ts";
import { drawCalendar, drawHeatmap } from "./kinds/grids.ts";
import { drawLine } from "./kinds/line.ts";
import { drawDonut, drawProgress } from "./kinds/parts.ts";
import { drawScatter } from "./kinds/scatter.ts";
import { drawTimeline } from "./kinds/timeline.ts";
import type { CustomSpec, Part, Sheet, Spec } from "./spec.ts";
import { mix } from "./theme.ts";

export interface Picture {
  width: number;
  height: number;
  svg: string;
  customs: Custom[];
}

export type MakeKit = (ground: "surface" | "surfaceContainer") => Kit;

const margin = 16;
const seam = 8;
const outer = 46;
const inner = 14;
const pad = 34;

interface Open {
  top: boolean;
  bottom: boolean;
}

const isBare = (part: Part): boolean => part.kind === "stats" || part.kind === "ranking";
const stretches = (part: Part): boolean => part.kind === "bars" || part.kind === "line" || part.kind === "area" || part.kind === "scatter" || part.kind === "stats";

const drawCustom = (kit: Kit, part: CustomSpec, space: Space): Drawn => {
  const w = part.width ?? space.w;
  const key = `custom-${w}-${(part.svg ?? part.html)!.length}-${(part.svg ?? part.html)!}`;
  const h = kit.bodyHeight(key, { type: part.svg === undefined ? "html" : "svg", code: (part.svg ?? part.html)!, width: w });
  if (!h) kit.problem("the svg or html draws nothing. An svg needs a viewBox.");
  return { w, h: Math.max(h, 1), svg: "", customs: [{ key, x: 0, y: 0, w, h: Math.max(h, 1) }] };
};

const drawPart = (kit: Kit, part: Part, space: Space, open: Open): Drawn => {
  switch (part.kind) {
    case "bars": return drawBars(kit, part, space);
    case "line":
    case "area": return drawLine(kit, part, space);
    case "donut": return drawDonut(kit, part, space);
    case "progress": return drawProgress(kit, part, space);
    case "scatter": return drawScatter(kit, part, space);
    case "heatmap": return drawHeatmap(kit, part, space);
    case "calendar": return drawCalendar(kit, part, space);
    case "timeline": return drawTimeline(kit, part, space);
    case "stats": return drawStats(kit, part, space, open);
    case "compare": return drawCompare(kit, part, space);
    case "ranking": return drawRanking(kit, part, space, open);
    case "flow": return drawFlow(kit, part, space);
    case "custom": return drawCustom(kit, part, space);
  }
};

const emblems: Record<Spec["kind"], ShapeName> = {
  bars: "cookie", line: "sunny", area: "cookie6", donut: "cookie12", progress: "cookie9", scatter: "clover", heatmap: "square", calendar: "sunny",
  timeline: "pentagon", stats: "cookie6", compare: "diamond", ranking: "cookie9", flow: "clover", custom: "cookie", sheet: "cookie12",
};

const banner = (kit: Kit, spec: { kind: Spec["kind"]; title?: string | undefined; subtitle?: string | undefined }, width: number): { h: number; svg: string } => {
  const { roles } = kit.theme;
  const room = width - 2 * pad;
  if (!spec.title && !spec.subtitle) return { h: 0, svg: "" };
  const title = spec.title ?? "";
  const mostly = type.title.find((entry) => entry >= 52 && !wrap(kit, title, entry, 850, room - (spec.subtitle ? 142 : 110), 1).cut);
  const size = mostly ?? type.title.find((entry) => !wrap(kit, title, entry, 850, room, 1).cut) ?? 52;
  const heading = fitted(kit, title, size, 850, room, 3);
  const under = spec.subtitle ? fitted(kit, spec.subtitle, type.subtitle, 600, room, 3) : { lines: [] };
  const titleH = heading.lines.length * size * 1.06;
  const underH = under.lines.length ? under.lines.length * type.subtitle * 1.22 + (title ? 10 : 0) : 0;
  const h = titleH + underH + 52;
  const mark = mix(roles.primaryContainer, roles.primary, kit.theme.mode === "dark" ? 0.13 : 0.16);
  const radius = Math.min(h * 0.64, 116);
  const corners: Corners = [outer, outer, inner, inner];
  const clip = kit.id();
  return {
    h,
    svg: block(0, 0, width, h, roles.primaryContainer, corners)
      + `<clipPath id="${clip}">${block(0, 0, width, h, "#000", corners)}</clipPath><g clip-path="url(#${clip})">${shape(emblems[spec.kind], width - radius * 0.66, h * 0.54, radius, mark)}</g>`
      + lines(pad, 26 + size * 0.86, heading.lines, { size, weight: 850, fill: roles.onPrimaryContainer, leading: 1.06 })
      + lines(pad, 26 + titleH + (title ? 10 : 0) + type.subtitle * 0.86, under.lines, { size: type.subtitle, weight: 600, fill: mix(roles.primaryContainer, roles.onPrimaryContainer, 0.86), leading: 1.22 }),
  };
};

const noteFor = (kit: Kit, note: string | undefined, width: number): { h: number; svg: string } => {
  if (!note) return { h: 0, svg: "" };
  const found = fitted(kit, note, type.note, 600, width, 3).lines;
  return { h: found.length * type.note * 1.25 + 18, svg: lines(0, 18 + type.note * 0.95, found, { size: type.note, weight: 600, fill: kit.theme.roles.onSurfaceVariant, leading: 1.25 }) };
};

const shift = (customs: Custom[] | undefined, x: number, y: number): Custom[] => (customs ?? []).map((entry) => ({ ...entry, x: entry.x + x, y: entry.y + y }));

const single = (makeKit: MakeKit, spec: Part): Picture => {
  const bare = isBare(spec);
  const kit = makeKit(bare ? "surface" : "surfaceContainer");
  const { roles } = kit.theme;
  const side = bare ? 0 : pad;
  const drawn = drawPart(kit, spec, { w: spec.kind === "custom" && spec.width ? spec.width : 1000 - 2 * margin - 2 * side }, { top: !spec.title && !spec.subtitle, bottom: true });
  const across = Math.max(1000 - 2 * margin, drawn.w + 2 * side);
  const width = across + 2 * margin;
  const head = banner(kit, spec, across);
  const y = margin + (head.h ? head.h + seam : 0);
  const note = noteFor(kit, spec.note, across - 2 * pad);
  const h = drawn.h + 2 * side + note.h;
  const top = head.h ? inner : outer;
  const x = margin + side + (across - 2 * side - drawn.w) / 2;
  return {
    width,
    height: Math.ceil(y + h + margin),
    svg: move(margin, margin, head.svg) + (bare ? "" : block(margin, y, across, h, roles.surfaceContainer, [top, top, outer, outer])) + move(x, y + side, drawn.svg) + move(margin + pad, y + side + drawn.h, note.svg),
    customs: shift(drawn.customs, x, y + side),
  };
};

interface Placed {
  part: Part;
  row: number;
  column: number;
  span: number;
}

const rowsOf = (sheet: Sheet, columns: number): Placed[] => {
  const placed: Placed[] = [];
  let [row, column] = [0, 0];
  sheet.charts.forEach(({ part, wide }, index) => {
    const next = sheet.charts[index + 1];
    const alone = column === 0 && (!next || next.wide);
    const span = wide || alone ? columns : 1;
    if (column + span > columns) [row, column] = [row + 1, 0];
    placed.push({ part, row, column, span });
    column += span;
    if (column >= columns) [row, column] = [row + 1, 0];
  });
  return placed;
};

const sheet = (makeKit: MakeKit, spec: Sheet): Picture => {
  const columns = spec.columns ?? (spec.charts.length === 1 ? 1 : 2);
  const width = columns === 1 ? 1000 : 1160;
  const across = width - 2 * margin;
  const base = makeKit("surface");
  const { roles } = base.theme;
  const head = banner(base, spec, across);
  const placed = rowsOf(spec, columns);
  const rows = Math.max(...placed.map(({ row }) => row)) + 1;
  const one = (across - (columns - 1) * seam) / columns;
  let y = margin + (head.h ? head.h + seam : 0);
  let svg = move(margin, margin, head.svg);
  const customs: Custom[] = [];
  const side = columns === 1 ? pad : 28;
  for (let row = 0; row < rows; row++) {
    const cells = placed.filter((entry) => entry.row === row).map((entry) => {
      const kit = makeKit(isBare(entry.part) ? "surface" : "surfaceContainer");
      const w = entry.span * one + (entry.span - 1) * seam;
      const room = isBare(entry.part) ? w : w - 2 * side;
      const title = entry.part.title ? fitted(kit, entry.part.title, 38, 820, w - 2 * side, 2).lines : [];
      const under = entry.part.subtitle ? fitted(kit, entry.part.subtitle, 26, 600, w - 2 * side, 2).lines : [];
      const headH = title.length * 38 * 1.1 + under.length * 26 * 1.2 + (title.length || under.length ? 24 : 0);
      const note = noteFor(kit, entry.part.note, w - 2 * side);
      const open: Open = { top: row === 0 && !head.h && !headH, bottom: row === rows - 1 && !spec.note };
      const half = entry.span < columns;
      const draw = (h?: number): Drawn => drawPart(kit, entry.part, { w: entry.part.kind === "custom" && entry.part.width ? entry.part.width : room, ...(h ? { h } : {}) }, open);
      return { entry, kit, w, title, under, headH, note, draw, drawn: draw(half && stretches(entry.part) && entry.part.kind !== "stats" ? 400 : undefined) };
    });
    const edges = (cell: (typeof cells)[number]): number => (isBare(cell.entry.part) ? (cell.headH ? cell.headH + side : 0) : cell.headH + 2 * side) + cell.note.h;
    const h = Math.max(...cells.map((cell) => cell.drawn.h + edges(cell)));
    for (const cell of cells) {
      const { entry, w, title, under, headH, note, kit } = cell;
      const x = margin + entry.column * (one + seam);
      const bare = isBare(entry.part);
      const room = h - edges(cell);
      const drawn = stretches(entry.part) && room > cell.drawn.h + 4 ? cell.draw(room) : cell.drawn;
      if (drawn.w > w - (bare ? 0 : 2 * side) + 1) kit.problem(`the ${entry.part.kind} is too wide for its place in the sheet. Give it "wide": true, or its own picture.`);
      const [first, last, lowest, highest] = [entry.column === 0, entry.column + entry.span === columns, row === rows - 1, row === 0 && !head.h];
      if (!bare) svg += block(x, y, w, h, roles.surfaceContainer, [highest && first ? outer : inner, highest && last ? outer : inner, lowest && last ? outer : inner, lowest && first ? outer : inner]);
      const top = y + side - (bare ? side - 12 : 0);
      svg += lines(x + side, top + 38 * 0.84, title, { size: 38, weight: 820, fill: roles.onSurface, leading: 1.1 }) + lines(x + side, top + title.length * 38 * 1.1 + 26 * 0.92, under, { size: 26, weight: 600, fill: roles.onSurfaceVariant, leading: 1.2 });
      const spare = Math.max(0, room - drawn.h) / 2;
      const [dx, dy] = [x + (bare ? 0 : side) + Math.max(0, (w - (bare ? 0 : 2 * side) - drawn.w) / 2), y + (bare ? (headH ? headH + 12 : 0) : side + headH) + spare];
      svg += move(dx, dy, drawn.svg) + move(x + side, y + h - (bare ? 0 : side) - note.h, note.svg);
      customs.push(...shift(drawn.customs, dx, dy));
    }
    y += h + seam;
  }
  const note = noteFor(base, spec.note, across - 2 * pad);
  svg += move(margin + pad, y - seam, note.svg);
  return { width, height: Math.ceil(y - seam + note.h + margin), svg, customs };
};

export const compose = (makeKit: MakeKit, spec: Spec): Picture => (spec.kind === "sheet" ? sheet(makeKit, spec) : single(makeKit, spec));
