import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ffmpegPath from "ffmpeg-static";
import { exec, onPath } from "./lib/exec.ts";

const ffmpeg = ffmpegPath as unknown as string | null;

export const outputFile = (home: string, name: string): string => {
  const folder = join(home, "outbox");
  mkdirSync(folder, { recursive: true });
  return join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}-${name}`);
};

const done = (file: string): string => {
  if (!existsSync(file) || !statSync(file).size) throw new Error("Nothing was captured.");
  return file;
};

const runFfmpeg = async (args: string[], timeoutMs: number): Promise<void> => {
  if (!ffmpeg) throw new Error("ffmpeg isn't installed. Run npm install in the assistant repo.");
  await exec(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { timeoutMs });
};

const windowsOnly = (): void => {
  if (process.platform !== "win32") throw new Error("Capturing the screen only works on Windows. Page screenshots work with shot URL.");
};

export const findBrowser = (t3Home: string): string => {
  const linux = process.platform === "linux";
  const root = join(t3Home, "tools", "chrome-headless-shell", linux ? "linux64" : "win64");
  const bundled = existsSync(root)
    ? readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((version) => join(root, version, linux ? "chrome-headless-shell" : "chrome-headless-shell.exe"))
    : [];
  // T3 Code's own copy needs system libraries that may be missing on Linux, so an installed browser goes first there.
  const installed = linux ? onPath(["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "microsoft-edge"]) : undefined;
  const candidates = [
    ...(installed ? [installed] : []),
    ...bundled,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("No Chrome, Chromium or Edge found for page screenshots.");
  return found;
};

export const shotScreen = async (home: string): Promise<string> => {
  windowsOnly();
  const file = outputFile(home, "screen.png");
  await runFfmpeg(["-f", "gdigrab", "-framerate", "1", "-i", "desktop", "-frames:v", "1", file], 20_000);
  return done(file);
};

export const shotPage = async (home: string, t3Home: string, url: string, width = 1280, height = 900): Promise<string> => {
  if (!/^(https?|file):\/\//.test(url)) throw new Error("Give a full http(s) or file URL.");
  const file = outputFile(home, "page.png");
  await exec(findBrowser(t3Home), [
    "--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run", `--window-size=${width},${height}`,
    "--virtual-time-budget=8000", `--screenshot=${file}`, url,
  ], { timeoutMs: 45_000 });
  return done(file);
};

export const recordScreen = async (home: string, seconds: number): Promise<string> => {
  windowsOnly();
  const length = Math.min(60, Math.max(1, seconds));
  const file = outputFile(home, "screen.mp4");
  await runFfmpeg(["-f", "gdigrab", "-framerate", "20", "-i", "desktop", "-t", String(length), "-vf", "scale='min(1280,iw)':-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p", file], (length + 40) * 1_000);
  return done(file);
};

export const contactSheet = async (home: string, video: string, count = 9): Promise<string> => {
  if (!existsSync(video)) throw new Error(`${video} doesn't exist.`);
  if (!ffmpeg) throw new Error("ffmpeg isn't installed. Run npm install in the assistant repo.");
  const probe = await exec(ffmpeg, ["-hide_banner", "-i", video], { timeoutMs: 20_000 }).catch((error: Error) => error.message);
  const match = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(probe);
  const duration = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 1;
  const frames = Math.min(25, Math.max(1, count));
  const columns = Math.ceil(Math.sqrt(frames));
  const file = outputFile(home, "frames.jpg");
  await runFfmpeg(["-i", video, "-vf", `fps=${(frames / Math.max(duration, 0.1)).toFixed(4)},scale=640:-2,tile=${columns}x${Math.ceil(frames / columns)}`, "-frames:v", "1", "-q:v", "3", file], 90_000);
  return done(file);
};

export const shrinkVideo = async (home: string, video: string, maxBytes: number): Promise<string> => {
  const file = outputFile(home, "small.mp4");
  await runFfmpeg(["-i", video, "-vf", "scale='min(960,iw)':-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "32", "-c:a", "aac", "-b:a", "96k", "-fs", String(maxBytes), "-movflags", "+faststart", file], 120_000);
  return done(file);
};
