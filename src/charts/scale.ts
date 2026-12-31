export interface Format {
  unit?: string | undefined;
  decimals?: number | undefined;
}

const minus = (value: string): string => value.replace("-", "−");
const isMoney = (unit: string): boolean => /^\p{Sc}$/u.test(unit);
const steps: [number, string][] = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];

const digitsFor = (value: number, limit: number): number => {
  for (let digits = 0; digits < limit; digits++) if (Math.abs(Number(value.toFixed(digits)) - value) <= Math.abs(value) * 1e-9) return digits;
  return limit;
};

const withUnit = (value: string, unit = ""): string => (isMoney(unit) ? (value.startsWith("−") ? `−${unit}${value.slice(1)}` : `${unit}${value}`) : `${value}${unit}`);

const short = (value: number): string => {
  const [size, letter] = steps.find(([step]) => Math.abs(value) >= step * 0.9995) ?? [1, ""];
  const scaled = value / size;
  const room = Math.abs(scaled) >= 99.95 ? 0 : Math.abs(scaled) >= 9.995 ? 1 : 2;
  return `${scaled.toFixed(digitsFor(Number(scaled.toFixed(room)), room))}${letter}`;
};

export const formatter = (values: number[], { unit, decimals }: Format = {}): ((value: number) => string) => {
  const largest = Math.max(0, ...values.map(Math.abs));
  const room = largest >= 1_000 ? 0 : largest === 0 ? 0 : Math.min(8, Math.max(1, 2 - Math.floor(Math.log10(largest))));
  const needed = Math.max(0, ...values.map((value) => digitsFor(value, room)));
  const digits = decimals ?? (needed === 1 && isMoney(unit ?? "") ? 2 : needed);
  const plain = (value: number): string => {
    const size = Math.abs(value);
    if (value === 0) return "0";
    if (size >= 1e15 || size < 1e-6) return Number(value.toPrecision(2)).toExponential().replace("e+", "e");
    if (decimals === undefined && size >= 10_000) return short(value);
    const result = value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return Number(result.replaceAll(",", "")) === 0 ? String(Number(value.toPrecision(2))) : result;
  };
  return (value) => withUnit(minus(plain(value)), unit);
};

const niceStep = (span: number, count: number): number => {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  return power * ([1, 2, 2.5, 5, 10].find((step) => step * power >= raw * 0.999) ?? 10);
};

export interface Axis {
  min: number;
  max: number;
  ticks: number[];
}

export const niceAxis = (low: number, high: number, count = 4, tight = false): Axis => {
  const [from, to] = low === high ? (low === 0 ? [0, 1] : [Math.min(0, low), Math.max(0, high)]) : [low, high];
  const step = niceStep(to - from, count);
  const first = tight ? Math.ceil(from / step - 1e-9) : Math.floor(from / step + 1e-9);
  const last = tight ? Math.floor(to / step + 1e-9) : Math.ceil(to / step - 1e-9);
  const ticks = Array.from({ length: Math.min(20, last - first + 1) }, (_, index) => Number(((first + index) * step).toPrecision(12)));
  return { min: tight ? from : ticks[0]!, max: tight ? to : ticks.at(-1)!, ticks };
};

export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;

const dayPattern = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;
const clockPattern = /^(\d{1,2}):(\d{2})$/;

export const parseTime = (value: string): number | null => {
  const time = clockPattern.exec(value);
  if (time) return Number(time[1]) <= 24 && Number(time[2]) < 60 ? Number(time[1]) * hour + Number(time[2]) * minute : null;
  const match = dayPattern.exec(value);
  if (!match) return null;
  const [year, month, date, hours, minutes, seconds] = [match[1], match[2], match[3] ?? 1, match[4] ?? 0, match[5] ?? 0, match[6] ?? 0].map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(year, month - 1, date, hours, minutes, seconds);
  if (new Date(wall).getUTCMonth() !== month - 1 || hours > 24 || minutes > 59) return null;
  const zone = match[7];
  if (!zone) return wall;
  const sign = zone.startsWith("-") ? -1 : 1;
  const offset = /^z$/i.test(zone) ? 0 : sign * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
  const real = wall - offset * minute;
  return real - new Date(real).getTimezoneOffset() * minute;
};

export const isClock = (value: string): boolean => clockPattern.test(value);
export const hasHours = (value: string): boolean => /\d:\d\d/.test(value);

const show = (at: number, options: Intl.DateTimeFormatOptions): string => new Date(at).toLocaleString("en-US", { timeZone: "UTC", ...options });

export const clockText = (at: number): string => show(at, at % hour ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" });
export const dayText = (at: number): string => show(at, { month: "short", day: "numeric" });

export interface TimeTick {
  at: number;
  label: string;
}

const months = (from: number, to: number, step: number): TimeTick[] => {
  const start = new Date(from);
  const ticks: TimeTick[] = [];
  for (let index = Math.floor((start.getUTCFullYear() * 12 + start.getUTCMonth()) / step) * step; ; index += step) {
    const at = Date.UTC(Math.floor(index / 12), index % 12);
    if (at > to) return ticks;
    if (at >= from) ticks.push({ at, label: step >= 12 || index % 12 === 0 ? String(Math.floor(index / 12)) : show(at, { month: "short" }) });
  }
};

const evenly = (from: number, to: number, step: number, label: (at: number) => string): TimeTick[] => {
  const ticks: TimeTick[] = [];
  for (let at = Math.ceil(from / step) * step; at <= to; at += step) ticks.push({ at, label: label(at) });
  return ticks;
};

export const timeTicks = (from: number, to: number, most: number, dated = false): TimeTick[] => {
  const span = to - from || day;
  const small = [5 * minute, 15 * minute, 30 * minute, hour, 2 * hour, 3 * hour, 6 * hour, 12 * hour].find((step) => span / step <= most);
  if (small && !dated && span <= 2 * day) return evenly(from, to, small, (at) => (at % day === 0 && from >= day ? dayText(at) : clockText(at)));
  const days = [1, 2, 3, 7, 14].find((step) => span / (step * day) <= most);
  if (days && span <= 100 * day) {
    const start = Math.ceil(from / day) * day;
    return evenly(0, to - start, days * day, () => "").map(({ at }) => ({ at: at + start, label: dayText(at + start) }));
  }
  const step = [1, 2, 3, 6, 12, 24, 60, 120, 240, 600].find((count) => span / (count * 30.4 * day) <= most) ?? 1_200;
  return months(from, to, step);
};
