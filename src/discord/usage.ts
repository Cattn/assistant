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

// Business accounts are bold, to tell them from a personal one with the same initials.
const isBusiness = (account: LimitAccount) => /\b(business|team)\b/i.test(account.plan ?? "");

function shownName(account: LimitAccount) {
  const name = accountName(account);
  return isBusiness(account) ? "**" + name + "**" : name;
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
  if (elapsed === null) cells.push(filled === width ? "█" : "░");
  else cells.splice(Math.round(width * (1 - elapsed)), 0, "│");
  return cells.join("");
}

function windowTitle(driver: string, id: string, fallback: string) {
  if (driver !== "antigravity") return fallback;
  const match = /^(gemini|3p)-(5h|weekly)$/.exec(id);
  if (!match) return fallback;
  return (match[1] === "gemini" ? "Gemini Models" : "Claude and GPT models") + (match[2] === "5h" ? " · 5-hour" : " · Weekly");
}

// Five bars fit on a phone. A block has to stay under Discord's 4096 characters.
const barsPerLine = 5;
const accountsPerBlock = 20;
const colors = [0x9d91ff, 0xe49372, 0x54c8ae, 0x74abff];

const firms = new Map([["claudeAgent", "anthropic"], ["codex", "openai"], ["antigravity", "google"]]);

function providerCards(report: LimitsReport) {
  const providers = [...Object.entries(Object.groupBy(report.accounts, a => a.driver)).map(([driver, accounts]) =>
    ({ driver, title: driver === "claudeAgent" ? "Claude" : driver.charAt(0).toUpperCase() + driver.slice(1), accounts: accounts! })),
    ...(report.quotaSources ?? []).map(source => ({
      driver: "quota", title: source.label, accounts: source.accounts.map(a => ({
        driver: "quota", displayName: a.label, limits: { checkedAt: source.checkedAt, windows: a.windows },
      })),
    }))];

  return providers.map(provider => {
    const { driver, title } = provider;
    const names = [label(title), title];
    if (driver !== "quota") names.push(driver, firms.get(driver) ?? "");
    return { ...provider, names: [...new Set(names.map(name => name.trim().toLowerCase()).filter(Boolean))] };
  });
}

// Cache only names. Autocomplete cannot defer while T3 refreshes.
export function usageSuggestions(report: LimitsReport, readAt = Date.now()) {
  const choices = providerCards(report).map(({ title, names }) => ({ name: label(title), names }));
  return (input: string, now = Date.now()) => {
    if (now - readAt > 30 * 60000) return [];
    const query = input.trim().toLowerCase();
    return choices.filter(c => c.names.some(name => name.includes(query))).slice(0, 25)
      .map(({ name }) => ({ name, value: name }));
  };
}

export function usageMessages(report: LimitsReport, now = Date.now(), provider?: string | null): APIEmbed[][] {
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

  const providers = providerCards(report);
  const query = provider?.trim().toLowerCase();
  const selected = query ? providers.find(p => p.names.includes(query)) : undefined;
  if (query && !selected) {
    const available = providers.map(p => label(p.title));
    const lines = [label(provider!) + " isn’t available."];
    if (!available.length) lines.push("No providers reported.");
    for (let i = 0; i < available.length; i += 25) lines.push(available.slice(i, i + 25).join(", "));
    card("Unknown provider", 0xefb451, lines);
    return paginate(cards);
  }

  const warnings = new Set<string>();
  if (report.refreshFailed) warnings.add("Refresh failed. Showing cached readings.");
  // Notices are free-form provider errors. Keep the source, never forward the error body.
  for (const notice of report.notices) {
    const source = notice.match(/^([\p{L}\p{N} .·’'_-]{1,48}):/u)?.[1];
    if (selected) {
      const words = notice.toLowerCase().split(/[^\p{L}\p{N}]+/u);
      if (!selected.names.some(name => words.includes(name) || source?.toLowerCase() === name)) continue;
    }
    warnings.add((source ? label(source) : "Source " + (warnings.size + 1)) + " · Limits unavailable");
  }
  for (const [i, entry] of providers.entries()) {
    if (selected && entry !== selected) continue;
    const { driver, title, accounts } = entry;
    const blocks: string[] = [];
    const digits = String(accounts.length).length;
    for (const { window, rows, left, pace, ideal, next, numbers } of pool(driver, accounts, now)) {
      const summary = [next && "↻ +" + next.gain + "% in " + duration(next.at - now), pace && pace + " • Ideal " + ideal + "%"].filter(Boolean).join("  ·  ");
      const name = label(windowTitle(driver, window.id, window.label));
      const heading = "**" + name + "  ·  " + left + "% left**" + (summary ? "\n" + summary : "");
      const width = Math.max(3, Math.floor(27 / Math.min(rows.length, barsPerLine)) - 4);
      for (let start = 0; start < rows.length; start += accountsPerBlock) {
        const batch = rows.slice(start, start + accountsPerBlock);
        const bars: string[] = [];
        for (let i = 0; i < batch.length; i += barsPerLine) {
          bars.push("`" + batch.slice(i, i + barsPerLine).map(r => String(numbers.get(r.account)).padStart(digits) + bar(r.used, r.elapsed, width)).join(" ") + "`");
        }
        const lines = batch.map(({ account, used, at }) => {
          const stale = !(Date.parse(account.limits.checkedAt) >= now - 3 * 3600000);
          const clock = Number.isFinite(at) ? "  ↻ " + duration(at - now) : "";
          return "`" + String(numbers.get(account)).padStart(digits) + "` " + shownName(account) + "  **" + Math.round(100 - used) + "%**" + clock + (stale ? "  ⚠ stale" : "");
        });
        blocks.push([start ? "**" + name + "  ·  continued**" : heading, ...bars, ...lines].join("\n"));
      }
    }
    card(label(title), colors[i % colors.length]!, blocks);
  }
  if (!cards.length) warnings.add("No limits reported. Check usage access or add a hub in T3 Code.");
  if (warnings.size) card("⚠  Usage notices", 0xefb451, [...warnings]);
  return paginate(cards, (selected ? selected.accounts : providers.flatMap(p => p.accounts)).some(isBusiness));
}

function paginate(cards: APIEmbed[], business = false): APIEmbed[][] {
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
  for (const message of messages) message.at(-1)!.footer = { text: "T3 Code  ·  Local limits  ·  │ even pace" + (business ? "  ·  BOLD = business" : "") };
  return messages;
}
