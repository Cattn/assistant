import { argbFromHex, Hct, hexFromArgb, themeFromSourceColor } from "@ktibow/material-color-utilities-nightly";
import { fullHex, isHex } from "./presets.ts";

export type Mode = "dark" | "light";

const roles = [
  "primary", "onPrimary", "primaryContainer", "onPrimaryContainer", "secondary", "onSecondary", "secondaryContainer", "onSecondaryContainer",
  "tertiary", "onTertiary", "tertiaryContainer", "onTertiaryContainer", "error", "onError", "errorContainer", "onErrorContainer",
  "onSurface", "onSurfaceVariant", "outline", "outlineVariant",
] as const;

const surfaces = {
  dark: { surface: 6, surfaceContainerLowest: 4, surfaceContainerLow: 10, surfaceContainer: 12, surfaceContainerHigh: 17, surfaceContainerHighest: 22 },
  light: { surface: 98, surfaceContainerLowest: 100, surfaceContainerLow: 96, surfaceContainer: 94, surfaceContainerHigh: 92, surfaceContainerHighest: 90 },
} as const;

export type Role = (typeof roles)[number] | keyof typeof surfaces.dark;
export const roleNames: Role[] = [...roles, ...(Object.keys(surfaces.dark) as Role[])];

export interface Paint {
  bg: string;
  on: string;
}

export interface Theme {
  source: string;
  mode: Mode;
  roles: Record<Role, string>;
  series: Paint[];
  good: Paint;
  bad: Paint;
}

type Triple = [number, number, number];

const linear = (hex: string): Triple => {
  const value = argbFromHex(hex);
  return [16, 8, 0].map((shift) => {
    const channel = ((value >> shift) & 255) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as Triple;
};

const oklab = ([r, g, b]: Triple): Triple => {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};

const sight: Record<"normal" | "protan" | "deutan", Triple[]> = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};

const seen = (hex: string, eyes: keyof typeof sight): Triple => {
  const rgb = linear(hex);
  return oklab(sight[eyes].map((row) => Math.max(0, Math.min(1, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]))) as Triple);
};

const gap = (a: Triple, b: Triple): number => 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export const difference = (a: string, b: string, eyes: keyof typeof sight = "normal"): number => gap(seen(a, eyes), seen(b, eyes));

export const contrast = (a: string, b: string): number => {
  const light = (hex: string): number => {
    const [r, g, blue] = linear(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue + 0.05;
  };
  const [x, y] = [light(a), light(b)];
  return Math.max(x, y) / Math.min(x, y);
};

const hct = (hue: number, chroma: number, tone: number): string => hexFromArgb(Hct.from((hue + 360) % 360, chroma, tone).toInt());

export const inkOn = (hex: string): string => {
  const { hue, tone } = Hct.fromInt(argbFromHex(hex));
  const dark = hct(hue, 24, 6);
  const light = hct(hue, 12, 98);
  return tone > 60 || contrast(hex, dark) > contrast(hex, light) ? dark : light;
};

export const paint = (hex: string): Paint => ({ bg: hex, on: inkOn(hex) });

export const seriesCount = 8;
const turn = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

const muddy = (hue: number, tone: number, mode: Mode): boolean => mode === "dark" ? hue > 35 && hue < 125 && tone < 70 : hue > 60 && hue < 125 && tone < 42;

const views = (hex: string): Triple[] => [seen(hex, "normal"), seen(hex, "protan"), seen(hex, "deutan")];

const room = (a: Triple[], b: Triple[]): number => Math.min(gap(a[0]!, b[0]!) * 0.62, gap(a[1]!, b[1]!), gap(a[2]!, b[2]!));

const seriesPalette = (first: string, mode: Mode, surface: string): Paint[] => {
  const home = Hct.fromInt(argbFromHex(first)).hue;
  const tones = mode === "dark" ? [90, 84, 78, 72, 66, 60] : [28, 34, 40, 46, 52, 58];
  const wanted = mode === "dark" ? 78 : 42;
  const candidates = Array.from({ length: 36 }, (_, step) => (home + step * 10) % 360)
    .flatMap((hue) => tones.filter((tone) => !muddy(hue, tone, mode)).map((tone) => ({ hue, tone, hex: hct(hue, 50, tone) })))
    .filter(({ hex }) => contrast(hex, surface) >= 3 && Hct.fromInt(argbFromHex(hex)).chroma >= 26)
    .map((entry) => ({ ...entry, cost: turn(entry.hue, home) / 45 + Math.abs(entry.tone - wanted) / 20, views: views(entry.hex) }));
  const pick = (enough: number) => {
    const picked = [{ hex: first, hue: home, views: views(first) }];
    let tightest = Infinity;
    while (picked.length < seriesCount) {
      let best = { score: -Infinity, space: 0, entry: candidates[0]! };
      for (const entry of candidates) {
        const space = Math.min(...picked.map((other) => room(entry.views, other.views)));
        const repeat = turn(entry.hue, picked.at(-1)!.hue) < 40 || turn(entry.hue, home) < 25 ? 8 : 0;
        const score = Math.min(1, space / enough) * 40 - entry.cost - repeat;
        if (score > best.score) best = { score, space, entry };
      }
      tightest = Math.min(tightest, best.space);
      picked.push(best.entry);
    }
    return { picked, tightest };
  };
  const best = [8, 8.5, 9, 9.5, 10, 10.5, 11, 12, 13].map(pick).reduce((one, next) => (one.tightest >= 8 || next.tightest <= one.tightest ? one : next));
  return best.picked.map(({ hex }) => paint(hex));
};

const cache = new Map<string, Theme>();

export const makeTheme = (source: string, mode: Mode): Theme => {
  const key = `${source}/${mode}`;
  const known = cache.get(key);
  if (known) return known;
  const material = themeFromSourceColor(argbFromHex(source));
  const scheme = material.schemes[mode];
  const colors = Object.fromEntries([
    ...roles.map((role) => [role, hexFromArgb(scheme[role])]),
    ...Object.entries(surfaces[mode]).map(([role, tone]) => [role, hexFromArgb(material.palettes.neutral.tone(tone))]),
  ]) as Record<Role, string>;
  const tone = mode === "dark" ? 80 : 40;
  const theme: Theme = {
    source, mode, roles: colors,
    series: seriesPalette(colors.primary, mode, colors.surfaceContainer),
    good: paint(hct(150, 48, tone)),
    bad: paint(colors.error),
  };
  cache.set(key, theme);
  return theme;
};

const hues: Record<string, number> = { red: 25, orange: 58, yellow: 98, green: 148, teal: 200, cyan: 215, blue: 262, purple: 305, pink: 350 };

export const colorNames = ["primary", "secondary", "tertiary", "good", "bad", "muted", ...Object.keys(hues)];

export const paintOf = (theme: Theme, value: string | number): Paint => {
  const text = String(value).trim().toLowerCase();
  const { roles: role } = theme;
  if (/^[1-8]$/.test(text)) return theme.series[Number(text) - 1]!;
  if (isHex(text)) return paint(fullHex(text));
  if (text === "good") return theme.good;
  if (text === "bad" || text === "error") return theme.bad;
  if (text === "muted" || text === "grey" || text === "gray") return mutedPaint(theme);
  if (text === "primary" || text === "secondary" || text === "tertiary") return paint(role[text]);
  const hue = hues[text];
  if (hue === undefined) throw new Error(`"${value}" isn't a color. Use a number from 1 to 8 for the chart's own colors, a hex color, or one of: ${colorNames.join(", ")}.`);
  return paint(hct(hue, 54, theme.mode === "dark" ? (hue > 50 && hue < 110 ? 84 : 76) : hue > 50 && hue < 110 ? 48 : 42));
};

export const mutedPaint = (theme: Theme): Paint => {
  const { secondaryContainer, secondary, onSecondaryContainer } = theme.roles;
  return theme.mode === "dark" ? { bg: secondaryContainer, on: onSecondaryContainer } : paint(mix(secondaryContainer, secondary, 0.3));
};

export const mix = (from: string, to: string, amount: number): string => {
  const [a, b] = [argbFromHex(from), argbFromHex(to)];
  const part = (shift: number): string => Math.round(((a >> shift) & 255) * (1 - amount) + ((b >> shift) & 255) * amount).toString(16).padStart(2, "0");
  return `#${part(16)}${part(8)}${part(0)}`;
};
