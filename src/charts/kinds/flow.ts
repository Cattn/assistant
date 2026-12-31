import { graphlib, layout } from "@dagrejs/dagre";
import { block, centered, type Corners, type Drawn, fitted, type Kit, n, type Space, type } from "../draw.ts";
import type { Flow } from "../spec.ts";
import { mix, mutedPaint, type Paint, paintOf } from "../theme.ts";

interface Point {
  x: number;
  y: number;
}

interface Node {
  name: string;
  title: string[];
  note: string[];
  w: number;
  h: number;
  paint: Paint;
  shape: "box" | "pill" | "cut";
}

interface Laid {
  w: number;
  h: number;
  nodes: (Node & Point)[];
  edges: { points: Point[]; label: string[]; at: Point; labelW: number; from: string; to: string }[];
}

const size = 30;
const noteSize = 25;
const labelSize = 25;

const rounded = (points: Point[], radius: number): string => {
  let path = `M${n(points[0]!.x)} ${n(points[0]!.y)}`;
  for (let index = 1; index < points.length - 1; index++) {
    const [a, b, c] = [points[index - 1]!, points[index]!, points[index + 1]!];
    const [before, after] = [Math.hypot(b.x - a.x, b.y - a.y) || 1, Math.hypot(c.x - b.x, c.y - b.y) || 1];
    const [r1, r2] = [Math.min(radius, before / 2), Math.min(radius, after / 2)];
    path += `L${n(b.x - ((b.x - a.x) / before) * r1)} ${n(b.y - ((b.y - a.y) / before) * r1)}Q${n(b.x)} ${n(b.y)} ${n(b.x + ((c.x - b.x) / after) * r2)} ${n(b.y + ((c.y - b.y) / after) * r2)}`;
  }
  return `${path}L${n(points.at(-1)!.x)} ${n(points.at(-1)!.y)}`;
};

type Place = Point & { w: number; h: number };

const port = (near: Point, node: Place, direction: "right" | "down"): [Point, Point] => {
  const lead = 42;
  if (direction === "down") {
    const side = near.y <= node.y ? -1 : 1;
    const reach = Math.max(0, node.w / 2 - 44);
    const x = Math.min(Math.max(near.x, node.x - reach), node.x + reach);
    return [{ x, y: node.y + (side * node.h) / 2 }, { x, y: node.y + side * (node.h / 2 + lead) }];
  }
  const side = near.x <= node.x ? -1 : 1;
  const reach = Math.max(0, node.h / 2 - 30);
  const y = Math.min(Math.max(near.y, node.y - reach), node.y + reach);
  return [{ x: node.x + (side * node.w) / 2, y }, { x: node.x + side * (node.w / 2 + lead), y }];
};

const straightened = (points: Point[], from: Place, to: Place, direction: "right" | "down"): Point[] => {
  const [start, leave] = port(points[0]!, from, direction);
  const [end, enter] = port(points.at(-1)!, to, direction);
  return [start, leave, ...points.slice(1, -1), enter, end];
};

const arrange = (kit: Kit, spec: Flow, direction: "right" | "down", space: Space): Laid => {
  const { roles } = kit.theme;
  const names = [...new Set([...(spec.boxes ?? []).map(({ name }) => name), ...spec.arrows.flatMap(([from, to]) => [from, to])])];
  const incoming = new Set(spec.arrows.filter(([from, to]) => from !== to).map(([, to]) => to));
  const outgoing = new Set(spec.arrows.filter(([from, to]) => from !== to).map(([from]) => from));
  const room = direction === "right" ? (names.length <= 3 ? 250 : 210) : Math.min(420, space.w * 0.62);
  const plainTones: Paint[] = [{ bg: roles.primaryContainer, on: roles.onPrimaryContainer }, { bg: roles.secondaryContainer, on: roles.onSecondaryContainer }, { bg: roles.tertiaryContainer, on: roles.onTertiaryContainer }];
  const nodes = names.map((name): Node => {
    const box = spec.boxes?.find((entry) => entry.name === name);
    const title = fitted(kit, name, size, 780, room, 3);
    const note = box?.note ? fitted(kit, box.note, noteSize, 600, room, 3) : { lines: [], w: 0 };
    const [starts, ends] = [!incoming.has(name), !outgoing.has(name)];
    const paint = box?.color !== undefined ? paintOf(kit.theme, box.color)
      : spec.highlight ? (spec.highlight.includes(name) ? kit.theme.series[0]! : mutedPaint(kit.theme))
        : starts ? kit.theme.series[0]! : ends ? { bg: roles.tertiary, on: roles.onTertiary } : plainTones[(incoming.has(name) ? names.indexOf(name) : 0) % 3]!;
    const shape = box?.shape ?? (starts || ends ? "pill" : "box");
    return { name, title: title.lines, note: note.lines, paint, shape, w: Math.max(direction === "down" ? 230 : 120, title.w, note.w) + (shape === "pill" ? 72 : 56), h: title.lines.length * size * 1.14 + (note.lines.length ? note.lines.length * noteSize * 1.18 + 6 : 0) + 44 };
  });
  const worded = spec.arrows.some((arrow) => arrow[2]);
  const graph = new graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: direction === "right" ? "LR" : "TB", nodesep: direction === "right" ? 34 : 40, ranksep: (direction === "right" ? 78 : 84) + (worded ? 22 : 0), edgesep: 28, marginx: 2, marginy: 2 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.name, { width: node.w, height: node.h });
  const arrows = spec.arrows.map(([from, to, label]) => ({ from, to, label: label ? fitted(kit, label, labelSize, 650, direction === "right" ? 170 : 260, 3) : null }));
  arrows.forEach(({ from, to, label }, index) => graph.setEdge(from, to, label ? { width: label.w + 28, height: label.lines.length * labelSize * 1.16 + 14, labelpos: "c" } : { width: 0, height: 0 }, String(index)));
  layout(graph);
  const nodeAt = (name: string): Place => ({ ...(graph.node(name) as unknown as Point), ...nodes.find((node) => node.name === name)! });
  const info = graph.graph() as { width?: number; height?: number };
  return {
    w: info.width ?? 0,
    h: info.height ?? 0,
    nodes: nodes.map((node) => ({ ...node, ...(({ x, y }) => ({ x, y }))(graph.node(node.name) as unknown as Point) })),
    edges: arrows.map(({ from, to, label }, index) => {
      const edge = graph.edge(from, to, String(index)) as unknown as { points: Point[]; x?: number; y?: number };
      return { from, to, points: from === to ? edge.points : straightened(edge.points, nodeAt(from), nodeAt(to), direction), label: label?.lines ?? [], labelW: label?.w ?? 0, at: { x: edge.x ?? 0, y: edge.y ?? 0 } };
    }),
  };
};

export const drawFlow = (kit: Kit, spec: Flow, space: Space): Drawn => {
  const { roles } = kit.theme;
  const wanted: ("right" | "down")[] = spec.direction ? [spec.direction] : ["right", "down"];
  const tried = wanted.map((direction) => ({ laid: arrange(kit, spec, direction, space) }));
  const cost = ({ w, h }: Laid): number => Math.max(1, w / space.w) * 1.4 + Math.max(0, h - 460) / 700;
  const { laid } = tried.reduce((best, next) => (cost(next.laid) < cost(best.laid) ? next : best));
  const w = Math.max(space.w, laid.w);
  if (w > space.w * 1.45) kit.problem(`it's ${spec.direction ? "too wide to read in Discord. Leave out \"direction\", or use" : "too big to read well in Discord. Use"} fewer boxes and shorter words, or split it.`);
  const left = (w - laid.w) / 2;
  const color = mix(kit.ground, roles.onSurfaceVariant, 0.8);
  let [edges, boxes, labels] = ["", "", ""];
  for (const edge of laid.edges) {
    const points = edge.points.map(({ x, y }) => ({ x: x + left, y }));
    const [tip, before] = [points.at(-1)!, points.at(-2)!];
    const length = Math.hypot(tip.x - before.x, tip.y - before.y) || 1;
    const [dx, dy] = [(tip.x - before.x) / length, (tip.y - before.y) / length];
    const end = { x: tip.x - dx * 8, y: tip.y - dy * 8 };
    const back = { x: end.x - dx * 17, y: end.y - dy * 17 };
    const strong = spec.highlight?.includes(edge.from) && spec.highlight.includes(edge.to);
    const ink = strong ? kit.theme.series[0]!.bg : color;
    edges += `<path d="${rounded([...points.slice(0, -1), end], 34)}" fill="none" stroke="${ink}" stroke-width="6" stroke-linecap="round"/>`
      + `<path d="M${n(back.x - dy * 15)} ${n(back.y + dx * 15)}L${n(end.x)} ${n(end.y)}L${n(back.x + dy * 15)} ${n(back.y - dx * 15)}" fill="none" stroke="${ink}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (edge.label.length) {
      const h = edge.label.length * labelSize * 1.16 + 10;
      labels += block(edge.at.x + left - edge.labelW / 2 - 12, edge.at.y - h / 2, edge.labelW + 24, h, kit.ground, 14)
        + centered(edge.at.x + left, edge.at.y, edge.label, { size: labelSize, weight: 650, fill: roles.onSurfaceVariant, anchor: "middle" });
    }
  }
  for (const node of laid.nodes) {
    const corners: Corners = node.shape === "pill" ? Math.min(node.h / 2, 56) : node.shape === "cut" ? [8, 38, 8, 38] : 26;
    const [x, y] = [node.x + left, node.y];
    boxes += block(x - node.w / 2, y - node.h / 2, node.w, node.h, node.paint.bg, corners);
    const noteH = node.note.length ? node.note.length * noteSize * 1.18 + 6 : 0;
    boxes += centered(x, y - noteH / 2, node.title, { size, weight: 780, fill: node.paint.on, anchor: "middle", leading: 1.14 });
    if (node.note.length) boxes += centered(x, y + (node.title.length * size * 1.14) / 2 + 3, node.note, { size: noteSize, weight: 600, fill: mix(node.paint.bg, node.paint.on, 0.84), anchor: "middle", leading: 1.18 });
  }
  return { w, h: laid.h, svg: edges + labels + boxes };
};
