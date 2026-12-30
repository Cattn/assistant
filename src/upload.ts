import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { exec } from "./lib/exec.ts";

export interface UploadTarget {
  host: string;
  dir: string;
  url: string;
}

const spareBytes = 5_000_000_000;

export const uploadName = (value: string): string => {
  const name = value.trim().replace(/\s+/g, "-");
  if (!/^[\w][\w.()+-]{0,150}$/.test(name)) throw new Error(`"${name}" doesn't work as a file name. Use letters, numbers, dots and dashes.`);
  return name;
};

const ssh = (host: string, command: string): Promise<string> => exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, command], { timeoutMs: 120_000 });

const send = async (host: string, file: string, command: string): Promise<string> => {
  const hash = createHash("sha256");
  const child = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", host, command], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  let problem = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (problem += chunk));
  const closed = new Promise<number | null>((done, fail) => child.once("error", fail).once("close", done));
  const source = createReadStream(file);
  source.on("data", (chunk) => hash.update(chunk));
  const [sent, code] = await Promise.allSettled([pipeline(source, child.stdin), closed]);
  if (code.status === "rejected") throw code.reason;
  if (code.value !== 0) throw new Error(problem.trim() || `ssh exited with ${code.value}`);
  if (sent.status === "rejected") throw sent.reason;
  return hash.digest("hex");
};

export const upload = async (target: UploadTarget, args: string[], cwd: string): Promise<string> => {
  const { values, positionals } = parseArgs({ args, options: { name: { type: "string" } }, allowPositionals: true });
  if (!/^\/[^'\r\n]*$/.test(target.dir)) throw new Error("UPLOAD_DIR in .env has to be a full path on the server, like /srv/files.");
  if (positionals.length !== 1) throw new Error("Give one file. Put quotes around a path with spaces.");
  const file = resolve(cwd, positionals[0]!);
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`${file} isn't a file.`);
  const name = uploadName(values.name ?? basename(file));
  const { size } = statSync(file);
  const final = `${target.dir}/${name}`;
  const partial = `${target.dir}/.${randomUUID()}.part`;

  const state = await ssh(target.host, `test -d '${target.dir}' || exit 3; test -e '${final}' && echo taken; df -B1 --output=avail '${target.dir}' | tail -1`).catch((error: Error) => {
    throw new Error(`Can't use ${target.dir} on ${target.host}: ${error.message}`);
  });
  if (state.includes("taken")) throw new Error(`${name} is already there. Pick another one with --name, nothing gets replaced.`);
  if (Number(state.trim()) - size < spareBytes) throw new Error("Not enough free space on the server for that. It always leaves 5 GB free.");

  try {
    const local = await send(target.host, file, `cat > '${partial}'`);
    const remote = (await ssh(target.host, `sha256sum '${partial}'`)).slice(0, 64);
    if (remote !== local) throw new Error("The copy on the server doesn't match the file.");
    await ssh(target.host, `chmod 664 '${partial}' && ln '${partial}' '${final}'`);
  } finally {
    await ssh(target.host, `rm -f '${partial}'`).catch(() => undefined);
  }

  const url = `${target.url}/${encodeURIComponent(name)}`;
  const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(20_000) });
  if (!response.ok || Number(response.headers.get("content-length")) !== size) throw new Error(`It's on the server, but ${url} answered with ${response.status}.`);
  return `${url}\npublic for anyone with the link, no expiry`;
};
