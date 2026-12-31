import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chartHelp, makeChart } from "../src/charts/command.ts";
import { renderSpec } from "../src/charts/render.ts";
import { parseSpec, readSpec } from "../src/charts/spec.ts";
import { type CommandDeps, runCommand } from "../src/commands.ts";
import { findBrowser } from "../src/media.ts";
import { tempDir } from "./helpers.ts";

const t3Home = join(homedir(), ".t3");
const browser = ((): string => {
  try {
    return findBrowser(t3Home);
  } catch {
    return "";
  }
})();
const options = { skip: browser ? false : "no browser here", concurrency: 4 };

const examples = [...chartHelp().matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, json]) => json!);
const long = "a label that somebody made much longer than anyone would ever want it to be";

const hard: Record<string, unknown> = {
  "one value": { kind: "bars", data: [["only", 5]] },
  "30 upright bars": { kind: "bars", data: Array.from({ length: 30 }, (_, index) => [`2026-04-${String(index + 1).padStart(2, "0")}`, index * 7]) },
  "30 lying bars": { kind: "bars", data: Array.from({ length: 30 }, (_, index) => [`place number ${index}`, 30 - index]) },
  "zeros and gaps": { kind: "bars", data: [["a", 0], ["b", null]] },
  "a flat line of one point": { kind: "line", data: [["2026-01-01", 5]] },
  "eight lines": { kind: "line", series: ["a", "b", "c", "d", "e", "f", "g", "h"], data: [["Mon", 1, 2, 3, 4, 5, 6, 7, 8], ["Tue", 8, 7, 6, 5, 4, 3, 2, 1]] },
  "six lines ending together": { kind: "line", series: ["one", "two", "three", "four", "five", "six"], data: [["Mon", 1, 2, 3, 4, 5, 6], ["Tue", 5, 5, 5, 5, 5, 5]] },
  "emoji and other scripts": { kind: "ranking", data: [["🐸 frog", 3], ["日本語", 2], ["عربي", 1]] },
  "huge and tiny progress": { kind: "progress", data: [["a", 0.001], ["b", 99.99], ["c", 0], ["d", 3e9, 4e9]] },
};

test("the examples in the help draw without problems", options, async (t) => {
  await Promise.all(examples.map((json, index) => t.test(`example ${index + 1}`, async () => {
    const { png, problems } = await renderSpec(parseSpec(json), { browser, scale: 1 });
    assert.deepEqual(problems, []);
    assert.equal(png.subarray(1, 4).toString(), "PNG");
  })));
});

test("hard data draws without overlaps", options, async (t) => {
  await Promise.all(Object.entries(hard).map(([name, spec]) => t.test(name, async () => {
    const { problems } = await renderSpec(readSpec(spec), { browser, scale: 1 });
    assert.deepEqual(problems.filter((problem) => /overlap|runs out|cut off/.test(problem)), []);
  })));
});

test("long labels are wrapped, or cut and reported, never overlapping", options, async (t) => {
  const specs = [
    { kind: "bars", data: [[long, 5], ["b", 3]] },
    { kind: "donut", data: [[long, 5], ["b", 3]] },
    { kind: "scatter", data: [[long, 5, 1], ["b", 3, 2]] },
    { kind: "timeline", data: [[long, "2026-01-01", "2026-01-05"]] },
    { kind: "flow", arrows: [[long, "b", long]] },
    { kind: "ranking", data: [[long, 5, long]] },
    { kind: "compare", data: [[long, 5, 3], ["b", 1, 2]] },
    { kind: "stats", title: long + long, cards: [{ label: long, value: 1e14, note: long }, { value: 1 }, { value: 2 }] },
  ];
  await Promise.all(specs.map((spec) => t.test(spec.kind, async () => {
    const { problems } = await renderSpec(readSpec(spec), { browser, scale: 1 });
    assert.deepEqual(problems.filter((problem) => /overlap|runs out/.test(problem)), []);
  })));
});

test("custom text that overlaps or leaves its box is reported", options, async () => {
  const svg = "<svg viewBox='0 0 900 200'><text x='10' y='50' font-size='30'>first words</text><text x='30' y='55' font-size='30'>second words</text><text x='860' y='150' font-size='30'>outside</text><text x='10' y='150' font-size='9'>dust</text></svg>";
  const said = (await renderSpec(readSpec({ kind: "custom", svg }), { browser, scale: 1 })).problems.join("\n");
  assert.match(said, /"first words" and "second words" overlap/);
  assert.match(said, /"outside" runs out/);
  assert.match(said, /"dust" is too small/);
});

test("the chart command reads a file or stdin and prints the picture's path", options, async () => {
  const home = tempDir();
  const deps = { config: { homeDir: home, t3Home, ownerId: "1", upload: null } } as unknown as CommandDeps;
  const run = (argv: string[], stdin = ""): Promise<string> => runCommand(deps, { argv: ["chart", ...argv], stdin, cwd: home });
  writeFileSync(join(home, "spec.json"), '{"kind": "bars", "data": [["a", 1], ["b", 2]]}');
  writeFileSync(join(home, "own.html"), "<h1>hello</h1>");
  const [fromFile, fromPage] = [await run(["spec.json", "--theme", "Cobalt Blue", "--light"]), await run(["own.html"])];
  const fromStdin = await run(["-"], '{"kind": "donut", "data": [["a", 1], ["b", 2]]}');
  for (const [path, kind] of [[fromFile, "bars"], [fromPage, "custom"], [fromStdin, "donut"]] as const) {
    assert.match(path, new RegExp(`outbox.*-${kind}\\.png$`));
    assert.ok(existsSync(path) && readFileSync(path).length > 1_000);
  }
  await assert.rejects(run(["missing.json"]), /doesn't exist/);
  await assert.rejects(run(["-"]), /Nothing came in/);
  await assert.rejects(run(["spec.json", "--theme", "mud"]), /isn't a theme/);
  await assert.rejects(makeChart({ home, t3Home, color: "mud" }, { path: join(home, "spec.json"), stdin: "", light: false }), /CHART_COLOR in \.env/);
});
