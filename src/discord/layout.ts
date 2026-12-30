import { type APIMediaGalleryComponent, type APIMessageTopLevelComponent, ComponentType } from "discord.js";
import type { Part } from "../lib/text.ts";

const maxComponents = 40;
const maxText = 4_000;
const maxGallery = 10;
const media = /\.(png|jpe?g|gif|webp|mp4|mov|webm)$/i;

export const attachmentNames = (names: string[]): string[] => {
  const used = new Set<string>();
  return names.map((name, index) => {
    const plain = name.replace(/[^\w.-]+/g, "_");
    const safe = /^[a-z\d]/i.test(plain) ? plain : `file${plain}`;
    const unique = used.has(safe.toLowerCase()) ? `${index + 1}-${safe}` : safe;
    used.add(unique.toLowerCase());
    return unique;
  });
};

export const partsText = (parts: Part[]): string => parts.flatMap((part) => ("text" in part ? [part.text] : [])).join("\n\n");

export const arrange = (parts: Part[]): APIMessageTopLevelComponent[] | null => {
  const components: APIMessageTopLevelComponent[] = [];
  let gallery: APIMediaGalleryComponent | null = null;
  let length = 0;
  for (const part of parts) {
    if ("text" in part) {
      components.push({ type: ComponentType.TextDisplay, content: part.text });
      length += part.text.length;
      gallery = null;
      continue;
    }
    const url = `attachment://${part.file}`;
    if (!media.test(part.file)) {
      components.push({ type: ComponentType.File, file: { url } });
      gallery = null;
    } else if (gallery && gallery.items.length < maxGallery) gallery.items.push({ media: { url } });
    else {
      gallery = { type: ComponentType.MediaGallery, items: [{ media: { url } }] };
      components.push(gallery);
    }
  }
  return components.length && components.length <= maxComponents && length <= maxText ? components : null;
};
