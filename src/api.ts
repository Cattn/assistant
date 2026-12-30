import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { CommandInput } from "./commands.ts";
import { errorText } from "./lib/log.ts";

const maxBody = 1_000_000;

export const tokenFile = (dataDir: string): string => join(dataDir, "api-token");

const loadToken = (dataDir: string): string => {
  const file = tokenFile(dataDir);
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString("base64url"), { mode: 0o600 });
  }
  return readFileSync(file, "utf8").trim();
};

export const startApi = async (dataDir: string, port: number, run: (input: CommandInput) => Promise<string>): Promise<Server> => {
  const expected = Buffer.from(`Bearer ${loadToken(dataDir)}`);
  const server = createServer(async (request, response) => {
    const reply = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    const given = Buffer.from(request.headers.authorization ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reply(401, { error: "unauthorized" });
    if (request.method !== "POST" || request.url !== "/command") return reply(404, { error: "not found" });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBody) return reply(413, { error: "too large" });
        chunks.push(chunk);
      }
      reply(200, { output: await run(JSON.parse(Buffer.concat(chunks).toString("utf8")) as CommandInput) });
    } catch (error) {
      reply(400, { error: errorText(error) });
    }
  });
  server.requestTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
};
