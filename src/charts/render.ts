import { withPage } from "./browser.ts";
import { compose, type MakeKit, type Picture } from "./compose.ts";
import type { Body, Kit } from "./draw.ts";
import { call, installScript, layoutProblems, pageHtml, type Placed, type Seen } from "./page.ts";
import type { Spec } from "./spec.ts";
import { defaultSource, sourceColor } from "./presets.ts";
import { makeTheme } from "./theme.ts";

export interface Rendered {
  png: Buffer;
  width: number;
  height: number;
  problems: string[];
}

export interface RenderOptions {
  browser: string;
  source?: string | undefined;
  scale?: number;
}

const weights = [500, 600, 650, 700, 750, 800, 820, 850];
const maxHeight = 6_000;

export const renderSpec = async (spec: Spec, { browser, source = defaultSource, scale = 2 }: RenderOptions): Promise<Rendered> => {
  const theme = makeTheme(sourceColor(spec.theme ?? source), spec.mode ?? "dark");
  const widths = new Map<string, number>();
  const heights = new Map<string, number>();
  const bodies = new Map<string, Body>();
  let problems = new Set<string>();
  let ids = 0;
  let texts = new Map<string, [string, number]>();
  let unknown = new Set<string>();
  const makeKit: MakeKit = (ground): Kit => ({
    theme,
    ground: theme.roles[ground],
    width: (value, size, weight) => {
      const key = `${weight}|${value}`;
      const known = widths.get(key);
      if (known === undefined) texts.set(key, [value, weight]);
      return ((known ?? value.length * 55) * size) / 100;
    },
    bodyHeight: (key, body) => {
      bodies.set(key, body);
      if (!heights.has(key)) unknown.add(key);
      return heights.get(key) ?? 400;
    },
    problem: (message) => void problems.add(message),
    id: () => `clip-${++ids}`,
  });
  return withPage(browser, async (page) => {
    await page.open(pageHtml(theme));
    await page.run(installScript());
    await page.run(call("fonts", weights));
    let picture: Picture | null = null;
    for (let pass = 0; pass < 60 && !picture; pass++) {
      problems = new Set();
      texts = new Map();
      unknown = new Set();
      const next = compose(makeKit, spec);
      if (!texts.size && !unknown.size) picture = next;
      if (texts.size) {
        const found = await page.run<number[]>(call("widths", [...texts.values()]));
        [...texts.keys()].forEach((key, index) => widths.set(key, found[index]!));
      }
      if (unknown.size) {
        const keys = [...unknown];
        const found = await page.run<number[]>(call("heights", keys.map((key) => bodies.get(key)!)));
        keys.forEach((key, index) => heights.set(key, found[index]!));
      }
    }
    if (!picture) throw new Error("The layout didn't settle. Shorten the longest labels.");
    const { width, height, svg, customs } = picture;
    if (height > maxHeight) throw new Error(`The picture would be ${height} pixels tall, ${maxHeight} is the most. Show less, or split it.`);
    const placed: Placed[] = customs.map(({ key, x, y, w, h }) => ({ body: bodies.get(key)!, x, y, w, h }));
    const removed = await page.run<string[]>(call("mount", width, height, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`, placed));
    const seen = await page.run<{ texts: Seen[]; emoji: boolean }>(call("inspect"));
    const found = [...problems, ...layoutProblems(seen.texts, width)];
    if (removed.length) found.push(`removed from the svg or html because it isn't allowed: ${removed.slice(0, 8).join(", ")}`);
    if (!seen.emoji && seen.texts.some(({ value }) => /\p{Emoji_Presentation}/u.test(value))) found.push("this computer has no color emoji font, so emoji may be missing. On Linux, install fonts-noto-color-emoji.");
    if (height > width * 1.45) found.push(`it's tall (${width}x${height}), and Discord shrinks tall pictures. Fewer rows or a second picture read better.`);
    return { png: await page.shoot(width, height, scale), width, height, problems: found };
  });
};
