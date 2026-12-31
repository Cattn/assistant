import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Body, esc, type ShapeName, shapeNames, shapePath } from "./draw.ts";
import type { Theme } from "./theme.ts";

export const fontName = "Chart Sans";

let font = "";
const fontData = (): string => (font ||= readFileSync(join(import.meta.dirname, "fonts", "GoogleSansFlex-Rounded-VF.woff2")).toString("base64"));

const dashed = (name: string): string => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

const variables = (theme: Theme): string => [
  ...Object.entries(theme.roles).map(([role, value]) => [dashed(role), value]),
  ...theme.series.flatMap(({ bg, on }, index) => [[`series-${index + 1}`, bg], [`on-series-${index + 1}`, on]]),
  ["good", theme.good.bg], ["on-good", theme.good.on], ["bad", theme.bad.bg], ["on-bad", theme.bad.on],
].map(([name, value]) => `--${name}:${value}`).join(";");

const policy = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";

export const pageHtml = (theme: Theme): string => `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>
@font-face{font-family:"${fontName}";src:url(data:font/woff2;base64,${fontData()}) format("woff2");font-weight:1 1000}
html,body{margin:0;padding:0;background:${esc(theme.roles.surface)}}
#art{position:relative;overflow:hidden;${variables(theme)}}
#art,#try{font-family:"${fontName}",sans-serif;font-optical-sizing:none;color:${theme.roles.onSurface}}
#art>svg{display:block;position:absolute;left:0;top:0}
.own{position:absolute;contain:layout paint}
#try{position:absolute;left:0;top:0;visibility:hidden;${variables(theme)}}
</style></head><body><div id="art"></div><div id="try"></div></body></html>`;

const bodyStyle = `:host{display:block;font-family:"${fontName}",sans-serif;font-size:29px;font-weight:600;line-height:1.3;color:var(--on-surface)}
*{box-sizing:border-box}
.svg>svg{display:block;width:100%;height:auto}
svg text{font-family:inherit;fill:var(--on-surface)}
h1,h2,h3,p{margin:0}
h1{font-size:60px;font-weight:850;line-height:1.08}
h2{font-size:42px;font-weight:800;line-height:1.12}
h3{font-size:32px;font-weight:750;line-height:1.2}
small{font-size:25px;color:var(--on-surface-variant)}
.row{display:flex;gap:10px}.row>*{flex:1}
.stack{display:flex;flex-direction:column;gap:10px}
.card{background:var(--surface-container-highest);border-radius:36px;padding:28px 32px}
.card.primary{background:var(--primary);color:var(--on-primary)}
.card.tonal{background:var(--primary-container);color:var(--on-primary-container)}
.card.secondary{background:var(--secondary-container);color:var(--on-secondary-container)}
.card.tertiary{background:var(--tertiary-container);color:var(--on-tertiary-container)}
.card small{color:inherit;opacity:.85}
.big{font-size:96px;font-weight:850;line-height:1}
.pill{display:inline-block;background:var(--primary);color:var(--on-primary);border-radius:99px;padding:6px 22px;font-weight:750}`;

const symbols = `<svg width="0" height="0" style="position:absolute">${shapeNames.map((name: ShapeName) => `<symbol id="${name}" viewBox="-1.35 -1.35 2.7 2.7"><path d="${shapePath(name, 0, 0, 1)}"/></symbol>`).join("")}</svg>`;

const tags = {
  html: ["div", "span", "p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "b", "i", "strong", "em", "small", "br", "hr", "img", "section", "header", "footer", "figure", "figcaption", "code", "pre", "sup", "sub", "style"],
  svg: ["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textPath", "defs", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "symbol", "use", "marker", "title", "desc", "image", "style"],
};

const attributes = "class|id|style|width|height|colspan|rowspan|alt|src|href|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|fx|fy|dx|dy|d|points|transform|viewBox|preserveAspectRatio|fill|fill-opacity|fill-rule|stroke|stroke-width|stroke-opacity|stroke-linecap|stroke-linejoin|stroke-dasharray|stroke-dashoffset|stroke-miterlimit|opacity|color|font-size|font-weight|font-style|font-family|text-anchor|dominant-baseline|alignment-baseline|letter-spacing|rotate|offset|stop-color|stop-opacity|gradientUnits|gradientTransform|spreadMethod|clip-path|clip-rule|clipPathUnits|mask|maskUnits|maskContentUnits|patternUnits|patternTransform|patternContentUnits|marker-start|marker-mid|marker-end|markerWidth|markerHeight|markerUnits|refX|refY|orient|paint-order|textLength|lengthAdjust|startOffset|visibility|dir|lang|xmlns|xml:space|version".split("|");

export interface Placed {
  body: Body;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Seen {
  value: string;
  x: number;
  y: number;
  w: number;
  h: number;
  size: number;
  box: [number, number, number, number];
  own: boolean;
}

interface Kept {
  tags: typeof tags;
  attributes: string[];
  style: string;
  symbols: string;
}

interface Tools {
  chart: {
    fonts: (weights: number[]) => Promise<void>;
    widths: (items: [string, number][]) => number[];
    heights: (bodies: Body[]) => number[];
    mount: (width: number, height: number, svg: string, own: Placed[]) => string[];
    inspect: () => { texts: Seen[]; emoji: boolean };
  };
}

const install = (family: string, kept: Kept): void => {
  const removed = new Set<string>();
  const allowed = { html: new Set(kept.tags.html), svg: new Set(kept.tags.svg) };
  const names = new Set(kept.attributes);
  const svgSpace = "http://www.w3.org/2000/svg";
  const picture = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

  const css = (value: string): string => {
    const safe = value.replace(/\\|\/\*[\s\S]*?\*\//g, "").replace(/@import[^;]*;?/gi, "").replace(/(?:url|src)\(\s*(['"]?)(?!#)[^)]*\)/gi, "none").replace(/(?:-webkit-)?(?:image-set|image|cross-fade)\(/gi, "none(");
    if (safe !== value) removed.add("links in styles");
    return safe;
  };

  const copy = (from: Element): Element | null => {
    const svg = from.namespaceURI === svgSpace;
    const tag = svg ? from.localName : from.localName.toLowerCase();
    if (!allowed[svg ? "svg" : "html"].has(tag)) {
      removed.add(`<${tag.slice(0, 30)}>`);
      return null;
    }
    const to = document.createElementNS(from.namespaceURI, tag);
    for (const { name, value } of [...from.attributes]) {
      const plain = name === "xlink:href" ? "href" : name;
      const link = plain === "href" || plain === "src";
      if (!names.has(plain) || (link && !(plain === "href" && value.startsWith("#")) && !((tag === "img" || tag === "image") && picture.test(value)))) {
        removed.add(link ? `the link in <${tag}>` : name.slice(0, 30));
        continue;
      }
      if (plain === "xmlns") continue;
      to.setAttribute(plain, link ? value : css(value));
    }
    for (const child of [...from.childNodes]) {
      if (child.nodeType === 3) to.append(tag === "style" ? css(child.nodeValue ?? "") : (child.nodeValue ?? ""));
      else if (child.nodeType === 1) {
        const inner = copy(child as Element);
        if (inner) to.append(inner);
      }
    }
    return to;
  };

  const read = (markup: string): Element[] => {
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    return [...parsed.head.children, ...parsed.body.childNodes].flatMap((node) => {
      if (node.nodeType === 3 && node.nodeValue?.trim()) {
        const span = document.createElement("span");
        span.append(node.nodeValue);
        return [span];
      }
      const made = node.nodeType === 1 ? copy(node as Element) : null;
      return made ? [made] : [];
    });
  };

  const host = (body: Body): HTMLElement => {
    const element = document.createElement("div");
    const root = element.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = kept.style;
    const holder = document.createElement("div");
    holder.className = body.type;
    root.append(style, ...read(kept.symbols), holder);
    holder.append(...read(body.code));
    element.style.width = `${body.width}px`;
    return element;
  };

  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const art = document.getElementById("art")!;
  const attempt = document.getElementById("try")!;

  const colorEmoji = (): boolean => {
    canvas.canvas.width = canvas.canvas.height = 40;
    canvas.font = `30px "${family}", sans-serif`;
    canvas.fillStyle = "#000";
    canvas.fillText("😀", 0, 32);
    const data = canvas.getImageData(0, 0, 40, 40).data;
    for (let index = 0; index < data.length; index += 4) if (data[index + 3]! > 100 && data[index]! - data[index + 2]! > 60) return true;
    return false;
  };

  const inspect = (): { texts: Seen[]; emoji: boolean } => {
    const texts: Seen[] = [];
    const range = document.createRange();
    const visit = (node: Node, box: [number, number, number, number], own: boolean): void => {
      if (node.nodeType === 3) {
        const parent = node.parentElement!;
        if (!node.nodeValue?.trim() || parent.closest("style,title,desc,defs,symbol")) return;
        const style = getComputedStyle(parent);
        if (style.visibility === "hidden" || Number(style.opacity) === 0) return;
        range.selectNodeContents(node);
        const matrix = parent instanceof SVGGraphicsElement ? parent.getScreenCTM() : null;
        const size = Number.parseFloat(style.fontSize) * (matrix ? Math.hypot(matrix.a, matrix.b) : 1);
        const rows: DOMRect[] = [];
        for (const rect of range.getClientRects()) {
          const last = rows.at(-1);
          if (last && Math.abs(last.y - rect.y) < size * 0.4) rows[rows.length - 1] = new DOMRect(Math.min(last.x, rect.x), last.y, Math.max(last.right, rect.right) - Math.min(last.x, rect.x), Math.max(last.height, rect.height));
          else if (rect.width > 0) rows.push(rect);
        }
        for (const rect of rows) texts.push({ value: node.nodeValue.trim().slice(0, 80), x: rect.x, y: rect.y, w: rect.width, h: rect.height, size, box, own });
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      let inside = box;
      if (node instanceof HTMLElement) {
        const style = getComputedStyle(node);
        if (style.display === "none") return;
        if (style.overflowX !== "visible" || style.contain.includes("paint")) {
          const rect = node.getBoundingClientRect();
          const [x, y] = [Math.max(box[0], rect.x), Math.max(box[1], rect.y)];
          inside = [x, y, Math.min(box[0] + box[2], rect.right) - x, Math.min(box[1] + box[3], rect.bottom) - y];
        }
        if (node.shadowRoot) visit(node.shadowRoot, inside, true);
      }
      for (const child of node.childNodes) visit(child, inside, own);
    };
    const frame = art.getBoundingClientRect();
    visit(art, [frame.x, frame.y, frame.width, frame.height], false);
    return { texts, emoji: colorEmoji() };
  };

  (globalThis as unknown as Tools).chart = {
    fonts: async (weights) => {
      await Promise.all(weights.map((weight) => document.fonts.load(`${weight} 40px "${family}"`, "Aa1")));
      if (!document.fonts.check(`600 40px "${family}"`)) throw new Error("The chart font didn't load.");
    },
    widths: (items) => {
      const sheet = document.createElementNS(svgSpace, "svg");
      const texts = items.map(([value, weight]) => {
        const text = document.createElementNS(svgSpace, "text");
        text.setAttribute("font-size", "100");
        text.setAttribute("font-weight", String(weight));
        text.append(value);
        return text;
      });
      sheet.append(...texts);
      attempt.replaceChildren(sheet);
      const found = texts.map((text) => text.getComputedTextLength());
      attempt.replaceChildren();
      return found;
    },
    heights: (bodies) => bodies.map((body) => {
      const element = host(body);
      attempt.replaceChildren(element);
      const height = element.getBoundingClientRect().height;
      attempt.replaceChildren();
      return Math.ceil(height);
    }),
    mount: (width, height, svg, own) => {
      removed.clear();
      art.style.width = `${width}px`;
      art.style.height = `${height}px`;
      art.replaceChildren(...read(svg), ...own.map(({ body, x, y, w, h }) => {
        const element = host(body);
        element.className = "own";
        element.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
        return element;
      }));
      return [...removed];
    },
    inspect,
  };
};

export const installScript = (): string => `(${install.toString()})(${JSON.stringify(fontName)}, ${JSON.stringify({ tags, attributes, style: bodyStyle, symbols } satisfies Kept)})`;

export const call = (name: keyof Tools["chart"], ...values: unknown[]): string => `chart.${name}(${values.map((value) => JSON.stringify(value)).join(",")})`;

const brief = (value: string): string => `"${value.length > 40 ? `${value.slice(0, 40)}…` : value}"`;

const hit = (a: Seen, b: Seen): boolean => {
  const trim = (seen: Seen) => ({ left: seen.x + 1, right: seen.x + seen.w - 1, top: seen.y + seen.h / 2 - seen.size * 0.36, bottom: seen.y + seen.h / 2 + seen.size * 0.36 });
  const [one, two] = [trim(a), trim(b)];
  return one.left < two.right && two.left < one.right && one.top < two.bottom && two.top < one.bottom;
};

export const layoutProblems = (texts: Seen[], width: number, small = 20): string[] => {
  const problems: string[] = [];
  for (const seen of texts) {
    const [x, y, w, h] = seen.box;
    const middle = seen.y + seen.h / 2;
    if (seen.x < x - 1 || seen.x + seen.w > x + w + 1 || middle - seen.size * 0.36 < y - 1 || middle + seen.size * 0.36 > y + h + 1) problems.push(`${brief(seen.value)} runs out of the picture or its box. Make it shorter or smaller.`);
    if (seen.own && (seen.size * 1_000) / width < small) problems.push(`${brief(seen.value)} is too small to read in Discord. Use a font size of ${Math.ceil((small * width) / 1_000)} or more.`);
  }
  const sorted = texts.toSorted((a, b) => a.y - b.y);
  sorted.forEach((one, index) => {
    for (let other = index + 1; other < sorted.length && sorted[other]!.y < one.y + one.h; other++) if (hit(one, sorted[other]!)) problems.push(`${brief(one.value)} and ${brief(sorted[other]!.value)} overlap.${one.own ? " Move them apart." : " Shorten them, or show fewer."}`);
  });
  return [...new Set(problems)];
};
