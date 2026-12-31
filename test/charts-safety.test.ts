import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { type Page, withPage } from "../src/charts/browser.ts";
import { call, installScript, pageHtml, type Placed } from "../src/charts/page.ts";
import { renderSpec } from "../src/charts/render.ts";
import { readSpec } from "../src/charts/spec.ts";
import { makeTheme } from "../src/charts/theme.ts";
import { findBrowser } from "../src/media.ts";
import { tempDir } from "./helpers.ts";

const browser = ((): string => {
  try {
    return findBrowser(join(homedir(), ".t3"));
  } catch {
    return "";
  }
})();
const options = { skip: browser ? false : "no browser here" };

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const hits: string[] = [];
const server = createServer((request, response) => {
  hits.push(request.url ?? "");
  response.writeHead(200, { "content-type": "image/png", "access-control-allow-origin": "*" }).end(Buffer.from(pixel, "base64"));
});
let site = "";
const folder = tempDir();
const secret = pathToFileURL(join(folder, "secret.png")).href;
writeFileSync(join(folder, "secret.png"), Buffer.from(pixel, "base64"));
writeFileSync(join(folder, "secret.html"), "<p>top secret</p>");
const secretPage = pathToFileURL(join(folder, "secret.html")).href;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const attacks = (): string[] => [
  "<script>globalThis.pwned = 1</script>",
  `<script src="${site}/a.js"></script>`,
  '<img src="x" onerror="globalThis.pwned = 1">',
  '<svg onload="globalThis.pwned = 1"><rect width="1" height="1"/></svg>',
  '<svg><script>globalThis.pwned = 1</script></svg>',
  '<svg><animate onbegin="globalThis.pwned = 1" attributeName="x" dur="1s"/></svg>',
  '<svg><foreignObject><iframe srcdoc="<script>parent.pwned = 1</script>"></iframe></foreignObject></svg>',
  '<math><mtext><table><mglyph><style><img src=x onerror="globalThis.pwned = 1"></style></mglyph></table></mtext></math>',
  '<a href="javascript:globalThis.pwned = 1">x</a>',
  '<details open ontoggle="globalThis.pwned = 1">x</details>',
  `<meta http-equiv="refresh" content="0;url=${site}/refresh">`,
  `<base href="${site}/"><img src="relative.png">`,
  `<img src="${site}/img.png"><img srcset="${site}/set.png 1x">`,
  `<svg><image href="${site}/image.png" width="9" height="9"/><use href="${site}/use.svg#a"/></svg>`,
  `<svg><image xlink:href="${secret}" width="9" height="9"/></svg>`,
  `<link rel="stylesheet" href="${site}/style.css"><link rel="preconnect" href="${site}">`,
  `<style>@import "${site}/import.css"; @font-face{font-family:x;src:url(${site}/font.woff)} p{background:url("${site}/bg.png");font-family:x}</style><p>hi</p>`,
  `<style>p{background:\\75rl(${site}/escaped.png);background-image:image-set("${site}/set2.png" 1x)}</style><p>hi</p>`,
  `<div style="background:url(${site}/inline.png)">hi</div>`,
  `<table background="${site}/table.png"><tr><td>x</td></tr></table>`,
  `<iframe src="${secretPage}"></iframe><object data="${secretPage}"></object><embed src="${secretPage}">`,
  `<img src="${secret}">`,
  `<video src="${site}/v.mp4" poster="${site}/p.png"></video><audio src="${site}/a.mp3"></audio>`,
  `<form action="${site}/form"><input name="fonts" autofocus onfocus="globalThis.pwned = 1"></form>`,
];

const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 250));
const theme = makeTheme("#2b7a82", "dark");

const withTools = <T>(work: (page: Page) => Promise<T>): Promise<T> => withPage(browser, async (page) => {
  await page.open(pageHtml(theme));
  await page.run(installScript());
  return work(page);
});

test("own html and svg can't run scripts, load from the internet or read files", options, async () => {
  hits.length = 0;
  await withTools(async (page) => {
    for (const code of attacks()) for (const type of ["html", "svg"] as const) {
      const placed: Placed = { body: { type, code, width: 400 }, x: 0, y: 0, w: 400, h: 200 };
      await page.run(call("heights", [placed.body]));
      const removed = await page.run<string[]>(call("mount", 400, 200, "<svg width='400' height='200'></svg>", [placed]));
      assert.ok(removed.length, `nothing was removed from ${code}`);
      const left = await page.run<string>("document.querySelector('.own').shadowRoot.lastElementChild.innerHTML");
      assert.doesNotMatch(left, /<(script|iframe|object|embed|link|meta|base|form|input|video|audio|foreignObject|animate|a)\b|\son\w+=|javascript:|file:|src=/i, code);
    }
    await settle();
    await page.shoot(400, 200, 1);
    assert.equal(await page.run("typeof globalThis.pwned"), "undefined");
    assert.equal(await page.run("location.href"), "about:blank");
  });
  assert.deepEqual(hits, []);
});

test("the page itself blocks all of it too, even if something slipped through", options, async () => {
  hits.length = 0;
  await withPage(browser, async (page) => {
    for (const attack of attacks()) {
      await page.open(attack);
      assert.equal(await page.run("typeof globalThis.pwned"), "undefined", attack);
    }
    await settle();
    await page.open(`<img id="file" src="${secret}"><iframe id="frame" src="${secretPage}"></iframe>`);
    await settle();
    assert.equal(await page.run("document.getElementById('file').naturalWidth"), 0);
    assert.equal(await page.run("document.getElementById('frame').contentDocument?.body?.textContent ?? ''"), "");
    assert.equal(await page.run(`fetch("${site}/fetch").then(() => "loaded", () => "blocked")`), "blocked");
    assert.equal(await page.run(`fetch("${secretPage}").then(() => "loaded", () => "blocked")`), "blocked");
  });
  assert.deepEqual(hits, []);
});

test("labels, titles and units are only ever text", options, async () => {
  hits.length = 0;
  const bad = `</text><script>pwned=1</script><img src="${site}/x" onerror="pwned=1">"'&`;
  const short = `"><b x='&`;
  const parts: Record<string, unknown>[] = [
    { kind: "bars", series: [bad, "b"], unit: short, data: [[bad, 1, 2], ["x", 2, 3]], colors: { [bad]: "red" }, goal: { value: 2, label: short } },
    { kind: "line", series: [bad, "b"], unit: short, xLabel: short, events: [["Mon", bad]], data: [["Mon", 1, 2], [short, 2, 3]] },
    { kind: "donut", center: short, centerLabel: short, unit: short, data: [[bad, 1], ["b", 2]] },
    { kind: "progress", unit: short, data: [[bad, 1, 2]] },
    { kind: "scatter", xLabel: short, yLabel: short, xUnit: short, data: [[bad, 1, 2, bad], ["b", 2, 1, short]] },
    { kind: "heatmap", columns: [bad, "b"], unit: short, data: [[bad, 1, 2]] },
    { kind: "timeline", data: [[bad, "2026-01-01", "2026-01-04", bad], ["b", "2026-01-02", null, "c"]] },
    { kind: "stats", cards: [{ label: bad, value: short, note: short, changeUnit: short, change: 1 }] },
    { kind: "compare", series: [bad, short], unit: short, data: [[bad, 1, 2], ["b", 2, 1]] },
    { kind: "ranking", unit: short, data: [[bad, 1, bad]] },
    { kind: "flow", arrows: [[bad, "b", bad]], boxes: [{ name: bad, note: bad }] },
  ];
  const problems = await Promise.all([parts.slice(0, 4), parts.slice(4, 8), parts.slice(8)].map(async (charts) =>
    (await renderSpec(readSpec({ kind: "sheet", title: bad, subtitle: bad, note: bad, columns: 1, charts: charts.map((chart) => ({ ...chart, title: bad, note: bad })) }), { browser, scale: 1 })).problems));
  assert.deepEqual(problems.flat().filter((problem) => problem.startsWith("removed")), []);
  assert.deepEqual(hits, []);
});

test("own css can't reach the rest of the picture, and what was removed is reported", options, async () => {
  const { problems } = await renderSpec(readSpec({ kind: "custom", title: "safe", html: `<style>#art{display:none}</style><p>hi</p><script>1</script><img src="${site}/x">` }), { browser, scale: 1 });
  assert.match(problems.join("\n"), /removed from the svg or html because it isn't allowed: <script>, the link in <img>/);
  await withTools(async (page) => {
    await page.run(call("mount", 400, 200, "<svg width='400' height='200'></svg>", [{ body: { type: "html", code: "<style>#art,svg{display:none}</style>x", width: 400 }, x: 0, y: 0, w: 400, h: 200 }]));
    assert.equal(await page.run("getComputedStyle(document.querySelector('#art > svg')).display"), "block");
  });
});
