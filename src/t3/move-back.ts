import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { dirname, join } from "node:path";
import { askT3, readEnvironment, SignInRefused, startMove, type T3Control } from "./control.ts";
import type { Handoff, LinkedEnvironment } from "./linked.ts";

interface SignIn {
  origin: string;
  token: string;
  expiresAt: number;
}

const scope = "orchestration:operate";
const command = "node scripts/setup.ts move-back";

export const pairingCommand = `t3 auth pairing create --scope ${scope} --ttl 5m --label "Discord assistant (move back)"`;

export class NotStarted extends Error {}

export const safeOrigin = (address: string): string => {
  const url = URL.parse(address);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) throw new Error("That address isn't http or https.");
  const { hostname, protocol, origin } = url;
  const near = hostname === "localhost" || hostname === "[::1]" || hostname.endsWith(".ts.net")
    || (isIPv4(hostname) && /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(hostname));
  if (protocol === "http:" && !near) throw new Error("Plain http is only fine for this machine, a LAN address like 192.168.1.5 or a .ts.net name. Use the https address.");
  return origin;
};

export class MoveBack {
  private readonly control: Pick<T3Control, "environmentId" | "links">;
  private readonly file: string;

  constructor(control: Pick<T3Control, "environmentId" | "links">, dataDir: string) {
    this.control = control;
    this.file = join(dataDir, "t3-move-back.json");
  }

  private saved(): Record<string, SignIn> {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Record<string, SignIn>;
    } catch {
      throw new NotStarted(`${this.file} can't be read. The owner has to delete it and run ${command} again in a terminal.`);
    }
  }

  private check({ environmentId, label }: LinkedEnvironment): SignIn {
    const signIn = this.saved()[environmentId];
    if (!signIn) throw new NotStarted(`Moving threads away from ${label} isn't set up. The owner does that in a terminal in the bot's folder: ${command}`);
    if (signIn.expiresAt < Date.now() + 60_000) throw new NotStarted(`The bot's sign-in on ${label} expired. The owner renews it in a terminal in the bot's folder: ${command} ${signIn.origin}`);
    return signIn;
  }

  async signIn(address: string, askCode: (label: string) => Promise<string>): Promise<LinkedEnvironment> {
    const origin = safeOrigin(address);
    const { environmentId } = await readEnvironment(origin).catch(() => {
      throw new Error(`No T3 Code answers at ${origin}.`);
    });
    const machine = (await this.control.links()).find((link) => link.environmentId === environmentId);
    if (!machine) throw new Error(`The T3 Code at ${origin} isn't linked to this machine. Link it in T3 Code first.`);
    const code = await askCode(machine.label);
    const response = await fetch(new URL("/oauth/token", origin), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: code,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        scope,
        client_label: "Discord assistant (move back)",
        client_device_type: "bot",
      }),
    });
    if (!response.ok) throw new Error(`${machine.label} refused the pairing code (${response.status}). Make a new one there, each works once.`);
    const issued = (await response.json().catch(() => null)) as { access_token: string; expires_in: number; scope: string } | null;
    if (issued?.scope !== scope) throw new Error(`${machine.label} gave other access than ${scope}, so nothing was saved.`);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ ...this.saved(), [environmentId]: { origin, token: issued.access_token, expiresAt: Date.now() + issued.expires_in * 1_000 } }), { mode: 0o600 });
    return machine;
  }

  async move(threadId: string, from: LinkedEnvironment, projectId?: string): Promise<Handoff> {
    const signIn = this.check(from);
    const here = await this.control.environmentId();
    const there = await readEnvironment(signIn.origin).catch(() => {
      throw new NotStarted(`${from.label} isn't answering at ${signIn.origin}. If its address changed, the owner runs ${command} again in a terminal.`);
    });
    if (there.environmentId !== from.environmentId) throw new NotStarted(`Another T3 Code answers at ${signIn.origin} now, not ${from.label}. The owner runs ${command} again in a terminal with the right address.`);
    try {
      return await startMove(askT3(signIn), threadId, here, projectId);
    } catch (error) {
      if (!(error instanceof SignInRefused)) throw error;
      if (error.status !== 401 && error.status !== 403) throw new NotStarted(`${from.label} can't take requests right now (${error.status}).`);
      throw new NotStarted(`${from.label} doesn't accept the bot's sign-in anymore. The owner renews it in a terminal in the bot's folder: ${command} ${signIn.origin}`);
    }
  }
}
