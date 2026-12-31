import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chartHelp } from "../src/charts/command.ts";
import { compose } from "../src/charts/compose.ts";
import type { Kit } from "../src/charts/draw.ts";
import { layoutProblems, type Seen } from "../src/charts/page.ts";
import { presets, sourceColor } from "../src/charts/presets.ts";
import { formatter, niceAxis, parseTime, timeTicks } from "../src/charts/scale.ts";
import { kindNames, parseSpec, readSpec } from "../src/charts/spec.ts";
import { contrast, difference, makeTheme, paintOf } from "../src/charts/theme.ts";

const theme = makeTheme("#2b7a82", "dark");
const teal = theme.series[0]!.bg;

const drawn = (spec: unknown): { svg: string; problems: string[] } => {
  const problems = new Set<string>();
  let ids = 0;
  const kit = (ground: "surface" | "surfaceContainer"): Kit => ({
    theme, ground: theme.roles[ground], width: (value, size) => value.length * size * 0.55, bodyHeight: () => 300, problem: (message) => void problems.add(message), id: () => `id${++ids}`,
  });
  return { svg: compose(kit, readSpec(spec)).svg, problems: [...problems] };
};

const boxes = (svg: string, fill: string): { x: number; y: number; w: number; h: number }[] =>
  [...svg.matchAll(new RegExp(`<path fill="${fill}" d="([^"]+)"`, "g"))].map(([, path]) => {
    const [xs, ys]: [number[], number[]] = [[], []];
    for (const [, command, rest] of path!.matchAll(/([MHVA])([^MHVAZ]*)/g)) {
      const values = rest!.trim().split(/[\s,]+/).map(Number);
      if (command === "H") xs.push(values[0]!);
      else if (command === "V") ys.push(values[0]!);
      else {
        xs.push(values.at(-2)!);
        ys.push(values.at(-1)!);
      }
    }
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  });

test("eight series colors stay apart for every theme, also for color blind people", () => {
  for (const [name, source] of Object.entries(presets)) for (const mode of ["dark", "light"] as const) {
    const { series, roles } = makeTheme(source, mode);
    assert.equal(series.length, 8);
    assert.equal(series[0]!.bg, roles.primary);
    series.forEach(({ bg, on }, index) => {
      assert.ok(contrast(bg, roles.surfaceContainer) >= 3, `${name} ${mode} ${index} against the background`);
      assert.ok(contrast(bg, on) >= 4, `${name} ${mode} ${index} text`);
      for (const other of series.slice(0, index)) {
        assert.ok(difference(bg, other.bg) >= 11, `${name} ${mode} ${bg} ${other.bg}`);
        for (const eyes of ["protan", "deutan"] as const) assert.ok(difference(bg, other.bg, eyes) >= 6.5, `${name} ${mode} ${eyes} ${bg} ${other.bg}`);
      }
    });
  }
});

test("themes and colors go by name or hex, and a wrong one says what works", () => {
  assert.equal(sourceColor("ocean teal"), "#2b7a82");
  assert.equal(sourceColor("#ABC"), "#aabbcc");
  assert.throws(() => sourceColor("url(http://x)"), /isn't a theme.*Ocean Teal/);
  assert.equal(paintOf(theme, 1).bg, teal);
  assert.equal(paintOf(theme, "#123456").bg, "#123456");
  assert.throws(() => paintOf(theme, 'red" onload="x'), /isn't a color/);
});

test("bar lengths are true to the numbers", () => {
  const across = boxes(drawn({ kind: "bars", data: [["a", 1000], ["b", 500], ["c", 7], ["d", 0]] }).svg, teal);
  assert.equal(across.length, 3);
  assert.ok(Math.abs(across[1]!.w / across[0]!.w - 0.5) < 0.001);
  assert.ok(Math.abs(across[2]!.w / across[0]!.w - 0.007) < 0.001);
  const upright = boxes(drawn({ kind: "bars", direction: "vertical", data: [["Mon", 80], ["Tue", 20], ["Wed", null]] }).svg, teal);
  assert.equal(upright.length, 2);
  assert.ok(Math.abs(upright[1]!.h / upright[0]!.h - 0.25) < 0.001);
  assert.equal(upright[0]!.y + upright[0]!.h, upright[1]!.y + upright[1]!.h);
});

test("bars below zero go the other way from the same line", () => {
  const { svg } = drawn({ kind: "bars", direction: "horizontal", data: [["a", 40], ["b", -20]] });
  const [plus] = boxes(svg, teal);
  const [less] = boxes(svg, theme.series[4]!.bg);
  assert.ok(Math.abs(less!.x + less!.w - plus!.x) < 0.02);
  assert.ok(Math.abs(less!.w / plus!.w - 0.5) < 0.001);
});

test("a bar that's too short to see is reported, not made longer", () => {
  assert.match(drawn({ kind: "bars", data: [["sun", 1e9], ["pea", 1]] }).problems.join(), /bar for "pea" is too short/);
});

test("numbers stay readable from tiny to huge", () => {
  const show = (values: number[], format = {}): string[] => values.map(formatter(values, format));
  assert.deepEqual(show([2.3, 2, 0]), ["2.3", "2.0", "0"]);
  assert.deepEqual(show([1284, 7]), ["1,284", "7"]);
  assert.deepEqual(show([48200, -1500000, 8.1e9], { unit: "$" }), ["$48.2K", "−$1.5M", "$8.1B"]);
  assert.deepEqual(show([999999, 12000]), ["1M", "12K"]);
  assert.deepEqual(show([500, 0.002]), ["500", "0.002"].map((value) => (value === "500" ? "500.0" : value)));
  assert.deepEqual(show([0.00012, 2e22]), ["0.00012", "2e22"]);
  assert.deepEqual(show([11.4], { unit: "$" }), ["$11.40"]);
  assert.deepEqual(show([99.6], { unit: "%" }), ["99.6%"]);
  assert.deepEqual(show([0.1 + 0.2]), ["0.3"]);
});

test("scales and dates", () => {
  assert.deepEqual(niceAxis(0, 410).ticks, [0, 200, 400, 600]);
  assert.deepEqual(niceAxis(0, 0).ticks.at(-1), 1);
  assert.ok(niceAxis(5, 5).max >= 5);
  assert.equal(parseTime("2026-01-31"), Date.UTC(2026, 0, 31));
  assert.equal(parseTime("2026-01-31T14:30"), Date.UTC(2026, 0, 31, 14, 30));
  assert.equal(parseTime("2026-02-31"), null);
  assert.equal(parseTime("soon"), null);
  assert.equal(parseTime("14:30"), 14.5 * 3_600_000);
  assert.equal(parseTime("2026-01-31T14:30Z")! - parseTime("2026-01-31T14:30+02:00")!, 2 * 3_600_000);
  for (const [from, to] of [["2026-01-01", "2026-01-02"], ["2026-01-01", "2026-03-02"], ["2020-01-01", "2026-03-02"], ["2026-01-01 08:00", "2026-01-01 09:10"]] as const) {
    const ticks = timeTicks(parseTime(from)!, parseTime(to)!, 6);
    assert.ok(ticks.length >= 1 && ticks.length <= 8, `${from} ${to}: ${ticks.length}`);
  }
});

test("a spec that doesn't make sense says how to fix it", () => {
  const wrong = (spec: unknown, message: RegExp): void => void assert.throws(() => readSpec(spec), message);
  wrong([], /one JSON object/);
  wrong({ data: [] }, /no "kind".*bars, line/);
  wrong({ kind: "pie" }, /no kind called "pie".*donut/);
  wrong({ kind: "constructor" }, /no kind called/);
  wrong({ kind: "bars", dat: [["a", 1]] }, /no field called "dat".*bars takes: .*data/);
  wrong({ kind: "bars", data: [] }, /data is empty/);
  wrong({ kind: "bars", data: [["a", "12"]] }, /data\[0\]\[1\] should be a plain number/);
  wrong({ kind: "bars", data: [["a", 1], ["b", 1, 2]] }, /data\[1\] has 2 values and data\[0\] has 1/);
  wrong({ kind: "bars", data: [["a", 1, 2]] }, /"series" has to name them/);
  wrong({ kind: "bars", series: ["x"], data: [["a", 1, 2]] }, /1 names, but a row has 2/);
  wrong({ kind: "bars", highlight: "z", data: [["a", 1]] }, /highlight names "z", but there's only: "a"/);
  wrong({ kind: "bars", data: [["a", null]] }, /every value is missing/);
  wrong({ kind: "donut", data: [["a", -1], ["b", 2]] }, /can't be negative/);
  wrong({ kind: "donut", data: [["a", 0]] }, /every part is 0/);
  wrong({ kind: "donut", data: Array.from({ length: 9 }, (_, index) => [`p${index}`, 1]) }, /over 8 parts.*other/);
  wrong({ kind: "progress", data: [["a", 120]] }, /120 of 100.*Set "max"/);
  wrong({ kind: "timeline", data: [["a", "2026-05-02", "2026-05-01"]] }, /ends before it starts/);
  wrong({ kind: "timeline", data: [["a", "next week"]] }, /"next week" in data isn't a date/);
  wrong({ kind: "timeline", data: [["a", "2026-05-02"], ["b", "14:00"]] }, /some don't/);
  wrong({ kind: "heatmap", columns: ["x", "y"], data: [["a", 1]] }, /1 values, but there are 2 columns/);
  wrong({ kind: "flow" }, /nothing to draw/);
  wrong({ kind: "custom" }, /either "svg" or "html"/);
  wrong({ kind: "sheet", charts: [{ kind: "sheet", charts: [] }] }, /can't hold another sheet/);
  wrong({ kind: "sheet", charts: [{ kind: "bars", data: [["a", "b"]] }] }, /charts\[0\]: .*bars spec/);
  assert.throws(() => parseSpec("{kind: bars}"), /isn't valid JSON/);
});

test("hidden and direction changing characters are dropped, emoji stay whole", () => {
  const spec = readSpec({ kind: "bars", title: "a\u202Eb\nc", data: [["👩‍🚀 x\u0000", 1]] });
  assert.equal(spec.title, "a b c");
  assert.equal((spec as { data: unknown[][] }).data[0]![0], "👩‍🚀 x");
});

test("overlapping, cut off and tiny text is reported", () => {
  const seen = (value: string, x: number, y: number, size = 30, own = false): Seen => ({ value, x, y, w: 100, h: 36, size, box: [0, 0, 400, 400], own });
  assert.deepEqual(layoutProblems([seen("a", 0, 0), seen("b", 0, 40)], 1000), []);
  assert.match(layoutProblems([seen("a", 0, 0), seen("b", 50, 10)], 1000).join(), /"a" and "b" overlap/);
  assert.match(layoutProblems([seen("far", 350, 0)], 1000).join(), /"far" runs out/);
  assert.match(layoutProblems([seen("dust", 0, 0, 12, true)], 1000).join(), /too small to read/);
});

test("the help covers every kind, and its examples are valid", () => {
  for (const kind of kindNames) assert.match(chartHelp(kind), /```json/);
  assert.match(chartHelp("bars"), /^### bars/);
  assert.doesNotMatch(chartHelp("bars"), /### line/);
  assert.throws(() => chartHelp("pie"), /no kind called/);
  const examples = [...chartHelp().matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, json]) => json!);
  assert.ok(examples.length >= 14);
  for (const json of examples) parseSpec(json);
});

test("the font comes with its license", () => {
  assert.match(readFileSync(join(import.meta.dirname, "..", "src", "charts", "fonts", "OFL.txt"), "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);
});
