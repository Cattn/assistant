import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { exec } from "../lib/exec.ts";
import { errorText } from "../lib/log.ts";

export type Question =
  | { type: "noul"; instructions: string; criteria?: { true_description: string; false_description: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export interface Answer {
  type: Question["type"];
  confidence: number;
  noul?: number;
  choice?: string;
  score?: number;
  probabilities?: Record<string, number>;
}

export interface Decision {
  answers: Record<string, Answer>;
  tokens: number;
  ms: number;
}

export interface DecisionSettings {
  project: string | undefined;
  location: string;
  model: string;
  apiKey: string | undefined;
}

export interface DeciderDeps {
  settings: DecisionSettings;
  log: (message: string) => void;
  timeoutMs?: number;
  fetch?: typeof fetch;
  signIn?: () => Promise<Token>;
  used?: (tokens: number) => void;
}

export interface Token {
  value: string;
  expiresAt: number;
}

export interface Decider {
  ask(input: string, questions: Record<string, Question>): Promise<Decision | null>;
}

const tokenUrl = "https://oauth2.googleapis.com/token";
export const maxInput = 24_000;
const tokenLasts = 45 * 60_000;
const signInPause = 5 * 60_000;
const tokenShape = /^[\w.~+/-]{20,8000}=*$/;
const ids = /^[A-Za-z0-9_-]{1,64}$/;

const credentialsFile = (): string => {
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) return process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const folder = process.env.CLOUDSDK_CONFIG ?? (process.platform === "win32" ? join(process.env.APPDATA ?? "", "gcloud") : join(homedir(), ".config", "gcloud"));
  return join(folder, "application_default_credentials.json");
};

export const fromGcloud = async (args: string, run = exec): Promise<Token> => {
  const installed = process.platform === "win32" && join(process.env.LOCALAPPDATA ?? "", "Google", "Cloud SDK", "google-cloud-sdk", "bin", "gcloud.cmd");
  const command = installed && existsSync(installed) ? `"${installed}"` : "gcloud";
  const windows = process.platform === "win32";
  const output = await run(windows ? `${command} ${args}` : command, windows ? [] : args.split(" "), { timeoutMs: 20_000, shell: windows }).catch(() => {
    throw new Error("gcloud gave no token. Check that it's installed and signed in");
  });
  const value = output.trim();
  return { value, expiresAt: Date.now() + tokenLasts };
};

const readSaved = (file: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {
    throw new Error("Google's saved sign-in file can't be read");
  }
};

export const signIn = async (): Promise<Token> => {
  const file = credentialsFile();
  if (!existsSync(file)) return fromGcloud("auth print-access-token");
  const saved = readSaved(file);
  if (saved.type !== "authorized_user") return fromGcloud("auth application-default print-access-token");
  const response = await fetch(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({ client_id: saved.client_id!, client_secret: saved.client_secret!, refresh_token: saved.refresh_token!, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Google refused the saved sign-in (${response.status})`);
  const token = (await response.json().catch(() => {
    throw new Error("Google's sign-in answer can't be read");
  })) as { access_token: string; expires_in: number };
  return { value: token.access_token, expiresAt: Date.now() + Math.min(tokenLasts, (token.expires_in - 120) * 1_000) };
};

export const endpoint = ({ project, location, apiKey }: DecisionSettings): string => {
  if (apiKey) return "https://generativelanguage.googleapis.com/v1beta/decisions";
  const host = location === "global" ? "aiplatform.googleapis.com" : `aiplatform.${location}.rep.googleapis.com`;
  return `https://${host}/v1/projects/${project}/locations/${location}/decisions`;
};

const isShare = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1;

const readAnswer = (question: Question, answer: Answer | undefined): boolean => {
  if (!answer || answer.type !== question.type || !isShare(answer.confidence)) return false;
  if (question.type === "noul") return isShare(answer.noul);
  if (!Object.values(answer.probabilities ?? {}).every(isShare)) return false;
  if (question.type === "choice") return answer.choice !== undefined && Object.hasOwn(question.criteria, answer.choice);
  return typeof answer.score === "number" && Number.isFinite(answer.score);
};

export class DecisionClient implements Decider {
  private readonly deps: DeciderDeps;
  private token: Token | null = null;
  private signingIn: Promise<Token> | null = null;
  private signInAfter = 0;
  private signedInAt = 0;
  private lastError = "";

  constructor(deps: DeciderDeps) {
    this.deps = deps;
  }

  async ask(input: string, questions: Record<string, Question>): Promise<Decision | null> {
    try {
      const decision = await this.request(input, questions);
      this.lastError = "";
      return decision;
    } catch (error) {
      const text = errorText(error);
      if (text !== this.lastError) this.deps.log(`Decision model didn't answer, carrying on without it: ${text}`);
      this.lastError = text;
      return null;
    }
  }

  private async headers(): Promise<Record<string, string>> {
    const { apiKey, project } = this.deps.settings;
    if (apiKey) return { "x-goog-api-key": apiKey };
    if (!this.token || Date.now() >= this.token.expiresAt) {
      if (Date.now() < this.signInAfter) throw new Error("the last Google sign-in didn't work, trying again in a few minutes");
      this.signingIn ??= (this.deps.signIn ?? signIn)().finally(() => (this.signingIn = null));
      try {
        const token = await this.signingIn;
        if (typeof token.value !== "string" || !tokenShape.test(token.value)) throw new Error("the Google sign-in gave something that isn't a token");
        if (this.token !== token) this.signedInAt = Date.now();
        this.token = token;
      } catch (error) {
        this.signInAfter = Date.now() + signInPause;
        throw error;
      }
    }
    return { authorization: `Bearer ${this.token.value}`, "x-goog-user-project": project! };
  }

  private report(tokens: number): void {
    if (tokens <= 0) return;
    try {
      this.deps.used?.(tokens);
    } catch (error) {
      this.deps.log(`Couldn't note what a decision used: ${errorText(error)}`);
    }
  }

  private async request(input: string, questions: Record<string, Question>): Promise<Decision> {
    const { settings, timeoutMs = 4_000 } = this.deps;
    if (input.length > maxInput) throw new Error("the text is too long for it");
    if (!Object.keys(questions).every((id) => ids.test(id))) throw new Error("a question has a bad id");
    const started = Date.now();
    const signal = AbortSignal.timeout(timeoutMs);
    const late = new Promise<never>((_done, fail) => signal.addEventListener("abort", () => fail(new Error(`no answer within ${timeoutMs / 1_000}s`)), { once: true }));
    late.catch(() => undefined);
    const headers = await Promise.race([this.headers(), late]);
    const response = await Promise.race([(this.deps.fetch ?? fetch)(endpoint(settings), {
      method: "POST", signal, headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ model: settings.model, input, questions }),
    }), late]);
    if (response.status === 401 && headers.authorization === `Bearer ${this.token?.value}`) {
      this.token = null;
      this.signInAfter = this.signedInAt + signInPause;
    }
    if (!response.ok) throw new Error(`Google answered ${response.status}`);
    const body = (await Promise.race([response.json(), late])) as { answers?: Record<string, Answer>; usage?: { total_input_tokens?: number }; prompt_feedback?: { block_reason?: string } };
    this.report(body.usage?.total_input_tokens ?? 0);
    for (const [id, question] of Object.entries(questions)) {
      if (!readAnswer(question, body.answers?.[id])) throw new Error(body.prompt_feedback?.block_reason ? "Google's own filter blocked the text" : "the answer didn't fit the question");
    }
    return { answers: body.answers!, tokens: body.usage?.total_input_tokens ?? 0, ms: Date.now() - started };
  }
}
