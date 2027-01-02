import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after } from "node:test";
import { DecisionClient, type Question } from "../src/decide/client.ts";

export interface Asked {
  url: string;
  headers: Record<string, unknown>;
  body: { model: string; input: string; questions: Record<string, Question> };
}

export type Reply = (asked: Asked) => { status?: number; body?: unknown; waitMs?: number; raw?: string };

export const fakeServer = async (reply: Reply) => {
  const asked: Asked[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const entry = { url: request.url!, headers: request.headers, body: JSON.parse(text) };
    asked.push(entry);
    const { status = 200, body = {}, waitMs = 0, raw } = reply(entry);
    setTimeout(() => response.writeHead(status, { "content-type": "application/json" }).end(raw ?? JSON.stringify(body)), waitMs);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const logs: string[] = [];
  const client = (values: { apiKey?: string; timeoutMs?: number; signIn?: () => Promise<{ value: string; expiresAt: number }>; used?: (tokens: number) => void } = {}) => new DecisionClient({
    settings: { project: "some-project", location: "global", model: "gemini-decision-2", apiKey: values.apiKey },
    log: (line) => logs.push(line), timeoutMs: values.timeoutMs ?? 10_000, ...(values.used ? { used: values.used } : {}),
    signIn: values.signIn ?? (async () => ({ value: "a-token-that-is-long-enough", expiresAt: Date.now() + 60_000 })),
    fetch: (url, init) => fetch(`${origin}${new URL(String(url)).pathname}`, init),
  });
  return { asked, logs, client };
};

export type Values = Record<string, number | Record<string, number>>;

export const answers = (questions: Record<string, Question>, values: Values) => Object.fromEntries(Object.entries(questions).map(([id, question]) => {
  const value = values[id];
  if (question.type === "choice") {
    const probabilities = (value ?? { [Object.keys(question.criteria)[0]!]: 1 }) as Record<string, number>;
    const [choice, confidence] = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]!;
    return [id, { type: "choice", choice, probabilities, confidence }];
  }
  if (question.type === "score") return [id, { type: "score", score: value ?? 0, probabilities: {}, confidence: 1 }];
  return [id, { type: "noul", noul: value ?? 0, confidence: Math.max(Number(value ?? 0), 1 - Number(value ?? 0)) }];
}));

export const says = (values: Values): Reply => ({ body }) => ({ body: { answers: answers(body.questions, values), usage: { total_input_tokens: 100 } } });
export const question: Record<string, Question> = { a: { type: "noul", instructions: "Is it?" } };
