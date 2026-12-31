import type { Theme } from "./theme.ts";

export type Corners = number | [number, number, number, number];

export interface Custom {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Drawn {
  w: number;
  h: number;
  svg: string;
  bare?: boolean;
  customs?: Custom[];
}

export interface Space {
  w: number;
  h?: number;
}

export interface Body {
  type: "svg" | "html";
  code: string;
  width: number;
}

export interface Kit {
  theme: Theme;
  ground: string;
  width: (text: string, size: number, weight: number) => number;
  bodyHeight: (key: string, body: Body) => number;
  problem: (message: string) => void;
  id: () => string;
}

export const type = { title: [68, 60, 52, 46], subtitle: 29, label: 29, axis: 25, note: 24, smallest: 22 } as const;

export const esc = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export const n = (value: number): string => String(Math.round(value * 100) / 100);

export interface TextStyle {
  size?: number;
  weight?: number;
  fill?: string;
  anchor?: "start" | "middle" | "end";
  halo?: string;
}

export const text = (x: number, y: number, value: string, { size = type.label, weight = 600, fill = "currentColor", anchor = "start", halo }: TextStyle = {}): string =>
  value ? `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${halo ? ` stroke="${halo}" stroke-width="8" stroke-linejoin="round" paint-order="stroke"` : ""}>${esc(value)}</text>` : "";

export const middle = (size: number): number => size * 0.355;

export const block = (x: number, y: number, w: number, h: number, fill: string, corners: Corners = 20): string => {
  if (w <= 0 || h <= 0) return "";
  const wanted = Array.isArray(corners) ? corners : [corners, corners, corners, corners];
  const [a, b, c, d] = wanted as [number, number, number, number];
  const shrink = Math.min(1, w / Math.max(a + b, c + d, 0.01), h / Math.max(a + d, b + c, 0.01));
  const [tl, tr, br, bl] = [a, b, c, d].map((radius) => radius * shrink) as [number, number, number, number];
  const arc = (radius: number, toX: number, toY: number): string => `A${n(radius)} ${n(radius)} 0 0 1 ${n(toX)} ${n(toY)}`;
  return `<path fill="${fill}" d="M${n(x + tl)} ${n(y)}H${n(x + w - tr)}${arc(tr, x + w, y + tr)}V${n(y + h - br)}${arc(br, x + w - br, y + h)}H${n(x + bl)}${arc(bl, x, y + h - bl)}V${n(y + tl)}${arc(tl, x + tl, y)}Z"/>`;
};

export const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width = 2, dash = ""): string =>
  `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${stroke}" stroke-width="${n(width)}" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;

const waves = (count: number, depth: number, start = 0) => (angle: number): number => 1 - depth + depth * Math.cos(count * (angle - start));

const polygon = (sides: number, start: number, soft: number) => (angle: number): number => {
  const step = (2 * Math.PI) / sides;
  const local = ((((angle - start) % step) + step) % step) - step / 2;
  const edge = Math.cos(Math.PI / sides) / Math.cos(local);
  return (edge ** -14 + soft ** -14) ** (-1 / 14);
};

const up = -Math.PI / 2;

const outlines = {
  circle: () => 1,
  square: polygon(4, Math.PI / 4, 0.88),
  triangle: polygon(3, up, 0.8),
  wedge: polygon(3, -up, 0.8),
  diamond: polygon(4, 0, 0.92),
  clover: (angle: number) => 0.6 + 0.4 * (Math.cos(2 * (angle - Math.PI / 4)) ** 2 + 0.012) ** 0.36,
  pentagon: polygon(5, up, 0.92),
  sunny: waves(8, 0.095),
  cookie: waves(4, 0.13, Math.PI / 4),
  cookie6: waves(6, 0.08, up),
  cookie9: waves(9, 0.055, up),
  cookie12: waves(12, 0.04, up),
} satisfies Record<string, (angle: number) => number>;

export type ShapeName = keyof typeof outlines;
export const shapeNames = Object.keys(outlines) as ShapeName[];
export const seriesShapes: ShapeName[] = ["circle", "square", "triangle", "diamond", "clover", "pentagon", "sunny", "wedge"];

const samples = 192;
const ready = new Map<ShapeName, [number, number][]>();

const outline = (name: ShapeName): [number, number][] => {
  const known = ready.get(name);
  if (known) return known;
  const radius = outlines[name];
  const angles = Array.from({ length: samples }, (_, index) => (index / samples) * 2 * Math.PI);
  const area = angles.reduce((sum, angle) => sum + radius(angle) ** 2, 0) / samples;
  const points = angles.map((angle): [number, number] => [(radius(angle) / Math.sqrt(area)) * Math.cos(angle), (radius(angle) / Math.sqrt(area)) * Math.sin(angle)]);
  ready.set(name, points);
  return points;
};

export const shapePath = (name: ShapeName, cx: number, cy: number, radius: number): string =>
  `M${outline(name).map(([x, y]) => `${n(cx + x * radius)} ${n(cy + y * radius)}`).join("L")}Z`;

export const shape = (name: ShapeName, cx: number, cy: number, radius: number, fill: string, ring = "", ringWidth = 5): string =>
  `<path d="${shapePath(name, cx, cy, radius)}" fill="${fill}"${ring ? ` stroke="${ring}" stroke-width="${ringWidth}" paint-order="stroke"` : ""}/>`;

const pieces = (value: string): string[] => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(value)].map((part) => part.segment);

const cutTo = (kit: Kit, value: string, size: number, weight: number, room: number): string => {
  const parts = pieces(value);
  let [low, high] = [0, parts.length];
  while (low < high) {
    const half = Math.ceil((low + high) / 2);
    if (kit.width(`${parts.slice(0, half).join("").trimEnd()}…`, size, weight) <= room) low = half;
    else high = half - 1;
  }
  return `${parts.slice(0, low).join("").trimEnd()}…`;
};

export interface Wrapped {
  lines: string[];
  w: number;
  cut: boolean;
}

export const wrap = (kit: Kit, value: string, size: number, weight: number, room: number, maxLines: number): Wrapped => {
  const lines: string[] = [];
  let current = "";
  let cut = false;
  const words = value.split(" ").flatMap((word) => {
    if (kit.width(word, size, weight) <= room) return [word];
    const parts: string[] = [];
    let part = "";
    for (const piece of pieces(word)) {
      if (part && kit.width(part + piece, size, weight) > room) {
        parts.push(part);
        part = "";
      }
      part += piece;
    }
    return [...parts, part];
  });
  words.forEach((word, index) => {
    if (cut) return;
    const next = current ? `${current} ${word}` : word;
    if (!current || kit.width(next, size, weight) <= room) {
      current = next;
      return;
    }
    if (lines.length === maxLines - 1) {
      current = cutTo(kit, [current, ...words.slice(index)].join(" "), size, weight, room);
      cut = true;
      return;
    }
    lines.push(current);
    current = word;
  });
  if (current) lines.push(current);
  return { lines, cut, w: Math.max(0, ...lines.map((entry) => kit.width(entry, size, weight))) };
};

export const cutNote = (value: string): string => `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}" is too long and got cut off. Make it shorter.`;

export const fitted = (kit: Kit, value: string, size: number, weight: number, room: number, maxLines = 1): Wrapped => {
  const result = wrap(kit, value, size, weight, room, maxLines);
  if (result.cut) kit.problem(cutNote(value));
  return result;
};

export const lines = (x: number, y: number, values: string[], style: TextStyle & { size: number; leading?: number }): string =>
  values.map((value, index) => text(x, y + index * style.size * (style.leading ?? 1.16), value, style)).join("");

export const centered = (x: number, cy: number, values: string[], style: TextStyle & { size: number; leading?: number }): string =>
  lines(x, cy + middle(style.size) - ((values.length - 1) * style.size * (style.leading ?? 1.16)) / 2, values, style);

export const move = (x: number, y: number, body: string): string => `<g transform="translate(${n(x)} ${n(y)})">${body}</g>`;

export interface LegendEntry {
  name: string;
  color: string;
  shape?: ShapeName;
}

export const legend = (kit: Kit, entries: LegendEntry[], width: number): { h: number; svg: string } => {
  const size = type.axis;
  let [x, y, svg] = [0, 0, ""];
  for (const entry of entries) {
    const name = fitted(kit, entry.name, size, 650, width - 62).lines[0] ?? "";
    const w = kit.width(name, size, 650) + 62;
    if (x && x + w > width) {
      x = 0;
      y += 54;
    }
    svg += block(x, y, w, 46, kit.theme.roles.surfaceContainerHighest, 23) + shape(entry.shape ?? "circle", x + 26, y + 23, 11, entry.color) + text(x + 45, y + 23 + middle(size), name, { size, weight: 650, fill: kit.theme.roles.onSurface });
    x += w + 8;
  }
  return { h: y + 46, svg };
};
