import { escapeMarkdown, type APIEmbed } from "discord.js";
import { pool, type LimitAccount, type LimitsReport } from "../t3/limits.ts";

function label(value: string) {
  const plain = value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\S+@\S+/g, "•••")
    .replace(/@/g, "＠").replace(/</g, "‹").replace(/>/g, "›").replace(/:\/\//g, "∶//").trim();
  return escapeMarkdown([...plain].slice(0, 48).join("") || "Unknown");
}

function accountName(account: LimitAccount) {
  if (account.displayName?.trim() && !account.displayName.includes("@")) return label(account.displayName);
  const [local, domain] = account.email?.split("@") ?? [];
  return local && domain ? label((local[0]! + domain[0]!).toUpperCase()) : "Account";
}

function duration(ms: number) {
  if (ms <= 0) return "resets now";
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + "d " + hours % 24 + "h";
  return hours ? hours + "h " + minutes % 60 + "m" : Math.max(1, minutes) + "m";
}

function bar(used: number, elapsed: number | null, width: number) {
  const filled = Math.round(width * (1 - used / 100));
  const cells: string[] = Array.from({ length: width }, (_, i) => i < filled ? "█" : "░");
  if (elapsed !== null) cells.splice(Math.round(width * (1 - elapsed)), 0, "│");
  return cells.join("");
}

function windowTitle(driver: string, id: string, fallback: string) {
  if (driver !== "antigravity") return fallback;
  const match = /^(gemini|3p)-(5h|weekly)$/.exec(id);
  if (!match) return fallback;
  return (match[1] === "gemini" ? "Gemini Models" : "Claude and GPT models") + (match[2] === "5h" ? " · 5-hour" : " · Weekly");
}

const colors = [0x9d91ff, 0xe49372, 0x54c8ae, 0x74abff];

export function usageMessages(report: LimitsReport, now = Date.now()): APIEmbed[][] {
  const cards: APIEmbed[] = [];
  function card(title: string, color: number, blocks: string[]) {
    let description = "";
    for (const block of blocks) {
      if (description && description.length + block.length + 2 > 4096) {
        cards.push({ title, color, description });
        description = "";
      }
      description += (description ? "\n\n" : "") + block;
    }
    if (description) cards.push({ title, color, description });
  }

  const warnings = new Set<string>();
  if (report.refreshFailed) warnings.add("Refresh failed. Showing cached readings.");
  // Notices are free-form provider errors. Keep the source, never forward the error body.
  for (const notice of report.notices) {
    const source = notice.match(/^([\p{L}\p{N} .·’'_-]{1,48}):/u)?.[1];
    warnings.add((source ? label(source) : "Source " + (warnings.size + 1)) + " · Limits unavailable");
  }
  const providers = [...Object.entries(Object.groupBy(report.accounts, a => a.driver)).map(([driver, accounts]) =>
    ({ driver, title: driver === "claudeAgent" ? "Claude" : driver.charAt(0).toUpperCase() + driver.slice(1), accounts: accounts! })),
    ...(report.quotaSources ?? []).map(source => ({
      driver: "quota", title: source.label, accounts: source.accounts.map(a => ({
        driver: "quota", displayName: a.label, limits: { checkedAt: source.checkedAt, windows: a.windows },
      })),
    }))];

  for (const [i, { driver, title, accounts }] of providers.entries()) {
    const blocks: string[] = [];
    for (const { window, rows, left, pace, next, numbers } of pool(driver, accounts, now)) {
      const summary = [next && "↻ +" + next.gain + "% in " + duration(next.at - now), pace].filter(Boolean).join("  ·  ");
      const heading = "**" + label(windowTitle(driver, window.id, window.label)) + "  ·  " + left + "% left**" + (summary ? "\n" + summary : "");
      for (let start = 0; start < rows.length; start += 5) {
        const batch = rows.slice(start, start + 5);
        const width = Math.max(3, Math.floor(27 / batch.length) - 4);
        const segments = batch.map(r => numbers.get(r.account) + bar(r.used, r.elapsed, width));
        const lines = batch.map(({ account, used, at }) => {
          const stale = !(Date.parse(account.limits.checkedAt) >= now - 3 * 3600000);
          const clock = Number.isFinite(at) ? "  ↻ " + duration(at - now) : "";
          return "`" + numbers.get(account) + "` " + accountName(account) + "  **" + Math.round(100 - used) + "%**" + clock + (stale ? "  ⚠ stale" : "");
        });
        blocks.push([heading, "`" + segments.join(" ") + "`", ...lines].join("\n"));
      }
    }
    card(label(title), colors[i % colors.length]!, blocks);
  }
  if (!cards.length) warnings.add("No limits reported. Check usage access or add a hub in T3 Code.");
  if (warnings.size) card("⚠  Usage notices", 0xefb451, [...warnings]);
  const messages: APIEmbed[][] = [];
  let size = 0;
  for (const embed of cards) {
    const length = embed.title!.length + embed.description!.length;
    if (!messages.length || messages.at(-1)!.length === 10 || size + length > 5900) {
      messages.push([]);
      size = 0;
    }
    messages.at(-1)!.push(embed);
    size += length;
  }
  for (const message of messages) message.at(-1)!.footer = { text: "T3 Code  ·  Local limits  ·  │ even pace" };
  return messages;
}
