import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorText } from "./log.ts";

export const imageLimits = { bytes: 8_000_000, perMessage: 4, perFetch: 10 };

export interface ImageSource {
  url: string;
  size: number;
  type: string | null;
}

export interface SavedImages {
  files: string[];
  skipped: string[];
}

export const imageExtension = (bytes: Buffer): "png" | "jpg" | "gif" | "webp" | null => {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpg";
  if (/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return "gif";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
};

const tooBig = `over ${imageLimits.bytes / 1e6} MB`;

const load = async (source: ImageSource): Promise<Buffer> => {
  if (source.size > imageLimits.bytes) throw new Error(tooBig);
  const response = await fetch(source.url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok || !response.body) throw new Error(`download failed with status ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > imageLimits.bytes) throw new Error(tooBig);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

export const saveImages = async (folder: string, messageId: string, sources: ImageSource[], max: number): Promise<SavedImages> => {
  const files: string[] = [];
  const skipped: string[] = [];
  for (const [index, source] of sources.entries()) {
    try {
      if (source.type && !/^image\/(png|jpeg|gif|webp)\b/.test(source.type)) throw new Error("not a png, jpeg, gif or webp image");
      if (files.length >= max) throw new Error(`only ${max} images are saved at a time`);
      const bytes = await load(source);
      const extension = imageExtension(bytes);
      if (!extension) throw new Error("not a png, jpeg, gif or webp image");
      mkdirSync(folder, { recursive: true });
      const file = join(folder, `${messageId}-image${index + 1}.${extension}`);
      writeFileSync(file, bytes);
      files.push(file);
    } catch (error) {
      skipped.push(`attachment ${index + 1} on ${messageId}: ${errorText(error)}`);
    }
  }
  return { files, skipped };
};
