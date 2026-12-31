import { block, type Drawn, fitted, type Kit, line, middle, shape, type Space, text, type } from "../draw.ts";
import { clockText, day, dayText, hour, isClock, parseTime, timeTicks } from "../scale.ts";
import type { Timeline } from "../spec.ts";
import { legendFor, ownColor, pill, seriesPaint } from "./shared.ts";

export const drawTimeline = (kit: Kit, spec: Timeline, space: Space): Drawn => {
  const { roles } = kit.theme;
  const clocks = isClock(String(spec.data[0]![1]));
  const items = spec.data.map(([label, from, to, group]) => {
    const start = parseTime(String(from))!;
    const end = to == null ? null : parseTime(String(to))!;
    return { label, group: group ?? "", start, end: end !== null && clocks && end < start ? end + day : end };
  });
  const dated = !clocks && spec.data.every((entry) => [entry[1], entry[2] ?? entry[1]].every((value) => !/:/.test(String(value))));
  const until = (item: (typeof items)[number]): number => (item.end === null ? item.start : dated ? item.end + day : item.end);
  const lanes = [...new Set(items.map(({ label }) => label))];
  const groups = [...new Set(items.map(({ group }) => group).filter(Boolean))];
  const now = spec.now === undefined ? null : parseTime(String(spec.now))!;
  const [first, last] = [Math.min(...items.map(({ start }) => start)), Math.max(...items.map(until))];
  const span = last - first || (dated ? day : hour);
  const [from, to] = [Math.min(first, now ?? first) - span * 0.015, Math.max(last, now ?? last, first + span) + span * 0.015];
  const [rowH, gap, size] = lanes.length <= 6 ? [58, 14, 28] : lanes.length <= 12 ? [44, 10, 26] : [36, 7, 24];
  const names = lanes.map((label) => fitted(kit, label, size, 700, space.w * (space.w < 600 ? 0.4 : 0.32), rowH >= size * 2.05 ? 2 : 1));
  const left = Math.max(...names.map((entry) => entry.w)) + 26;
  const plot = space.w - left;
  const at = (time: number): number => left + ((time - from) / (to - from)) * plot;
  const head = groups.length > 1 ? legendFor(kit, spec, groups, space.w) : { h: 0, svg: "" };
  let y0 = head.h ? head.h + 22 : 0;
  let back = head.svg;
  let front = "";
  if (now !== null) {
    const words = clocks ? clockText(now) : "today";
    const w = pill(kit, 0, 0, words, "", "").w;
    front += pill(kit, Math.min(Math.max(left, at(now) - w / 2), space.w - w), y0, words, roles.tertiary, roles.onTertiary).svg;
    y0 += 54;
  }
  const bottom = y0 + lanes.length * (rowH + gap) - gap;
  const ticks = timeTicks(from, to, Math.max(2, Math.floor(plot / 125)), dated);
  let edge = left - 20;
  for (const { at: tick, label } of ticks) {
    const x = at(tick);
    const half = kit.width(label, type.axis, 600) / 2;
    const middleX = Math.min(Math.max(x, left + half), space.w - half);
    back += line(x, y0 - 6, x, bottom + 10, roles.outlineVariant, 2);
    if (middleX - half < edge + 14) continue;
    edge = middleX + half;
    back += text(middleX, bottom + 18 + type.axis * 0.86, label, { size: type.axis, weight: 600, fill: roles.onSurfaceVariant, anchor: "middle" });
  }
  if (now !== null) back += block(at(now) - 3, y0 - 14, 6, bottom - y0 + 24, roles.tertiary, 3);
  lanes.forEach((label, lane) => {
    const y = y0 + lane * (rowH + gap);
    const strong = !spec.highlight || spec.highlight.includes(label) || items.some((item) => item.label === label && spec.highlight!.includes(item.group));
    const wrapped = names[lane]!.lines;
    wrapped.forEach((words, index) => (front += text(left - 26, y + rowH / 2 + middle(size) + (index - (wrapped.length - 1) / 2) * size * 1.08, words, { size, weight: 700, fill: strong ? roles.onSurface : roles.onSurfaceVariant, anchor: "end" })));
    for (const item of items.filter((entry) => entry.label === label)) {
      const paint = ownColor(kit, spec, label) ?? (groups.length ? seriesPaint(kit, { colors: spec.colors, highlight: strong ? undefined : [] }, item.group, Math.max(0, groups.indexOf(item.group))) : seriesPaint(kit, { colors: spec.colors, highlight: strong ? undefined : [] }, label, lanes.length <= 8 && !spec.highlight && spec.colors !== "one" ? lane : 0));
      if (item.end === null) {
        const x = at(item.start);
        back += shape("sunny", x, y + rowH / 2, rowH * 0.4, paint.bg, kit.ground);
        const when = clocks || !dated ? clockText(item.start) : dayText(item.start);
        const w = kit.width(when, 24, 700);
        const right = x + rowH * 0.4 + 14;
        front += right + w <= space.w ? text(right, y + rowH / 2 + middle(24), when, { size: 24, weight: 700, fill: roles.onSurfaceVariant, halo: kit.ground }) : text(x - rowH * 0.4 - 14, y + rowH / 2 + middle(24), when, { size: 24, weight: 700, fill: roles.onSurfaceVariant, anchor: "end", halo: kit.ground });
        continue;
      }
      const [x, end] = [at(item.start), at(until(item))];
      const w = Math.max(0, end - x);
      back += block(x, y, w, rowH, paint.bg, rowH / 2.1);
      const same = dayText(item.start).split(" ")[0] === dayText(item.end).split(" ")[0];
      const when = clocks || (!dated && until(item) - item.start < 2 * day) ? `${clockText(item.start)} – ${clockText(item.end)}` : item.end === item.start ? dayText(item.start) : `${dayText(item.start)} – ${same ? dayText(item.end).split(" ")[1] : dayText(item.end)}`;
      const whenSize = rowH > 40 ? 25 : 22;
      const whenW = kit.width(when, whenSize, 700);
      const beside = { from: end + 14, to: end + 14 + whenW };
      const free = beside.to <= space.w && !items.some((other) => other !== item && other.label === label && at(other.start) < beside.to + 10 && at(until(other)) > end) && (now === null || at(now) < end || at(now) > beside.to + 14);
      if (whenW + 32 > w && free) front += text(beside.from, y + rowH / 2 + middle(whenSize), when, { size: whenSize, weight: 650, fill: roles.onSurfaceVariant, halo: kit.ground });
      else if (whenW + 32 <= w) front += text(x + w / 2, y + rowH / 2 + middle(whenSize), when, { size: whenSize, weight: 700, fill: paint.on, anchor: "middle" });
    }
  });
  return { w: space.w, h: bottom + 18 + type.axis + 6, svg: back + front };
};
