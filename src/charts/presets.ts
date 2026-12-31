export const presets: Record<string, string> = {
  "Maple Rose": "#8f4a4c",
  Terracotta: "#b85d3b",
  "Amber Gold": "#a67c2e",
  "Forest Sage": "#3b7a57",
  "Ocean Teal": "#2b7a82",
  "Cobalt Blue": "#3d63a8",
  "Indigo Iris": "#6152a8",
  "Plum Violet": "#8e4a85",
};

export const defaultSource = "#2b7a82";

const shortHex = /^#[0-9a-f]{3}$/i;
const longHex = /^#[0-9a-f]{6}$/i;

export const isHex = (value: string): boolean => shortHex.test(value) || longHex.test(value);

export const fullHex = (value: string): string => (shortHex.test(value) ? `#${[...value.slice(1)].map((digit) => digit + digit).join("")}` : value).toLowerCase();

const plain = (value: string): string => value.toLowerCase().replace(/[^a-z0-9#]/g, "");

export const sourceColor = (value: string): string => {
  const text = value.trim();
  if (isHex(text)) return fullHex(text);
  const found = Object.keys(presets).find((name) => plain(name) === plain(text));
  if (!found) throw new Error(`"${text}" isn't a theme. Use a hex color like #2b7a82 or one of: ${Object.keys(presets).join(", ")}.`);
  return presets[found]!;
};
