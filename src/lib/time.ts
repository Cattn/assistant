const units: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

export const parseDuration = (value: string): number => {
  const parts = [...value.trim().toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*([smhdw])/g)];
  const total = parts.reduce((sum, [, amount, unit]) => sum + Number(amount) * units[unit!]!, 0);
  if (!total || parts.map((part) => part[0]).join("").replace(/\s/g, "") !== value.toLowerCase().replace(/\s/g, "")) {
    throw new Error(`Can't read "${value}" as a duration. Use something like 45m, 2h30m or 1d.`);
  }
  return total;
};

export const ago = (time: number | string, now = Date.now()): string => {
  const minutes = Math.max(0, Math.round((now - new Date(time).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / 1440)}d ago`;
};

export const clock = (time: number): string =>
  new Date(time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export const localDate = (time = Date.now()): string => {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
