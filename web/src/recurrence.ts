// Google-Calendar-style recurrence for Rosen calendar events (15 Dec 2026, Max's request).
// Shared by the browser (src/planner.ts), the Worker (worker/planner.ts) and briefings
// (src/automations.ts) so every place expands a series the same way.
//
// Stored flat on users/{uid}/calendar_events, next to the old `repeat` field:
//   repeat           "none" | "daily" | "weekly" | "monthly" | "yearly"   (the frequency)
//   repeat_interval  1..99 — "repeat every N days/weeks/months/years" (missing = 1, old events)
//   repeat_days      weekly only: [0..6] weekdays, 0 = Sunday (missing/null = the start weekday;
//                    [1,2,3,4,5] is Google's "Every weekday" preset)
//   repeat_monthly   monthly only: "day" (same date, e.g. the 15th) or "weekday"
//                    (e.g. the third Wednesday, Google's monthly preset).
//                    Missing = "day", so events made before this change keep their old dates.
//   repeat_end       "never" | "on" | "after"        (missing = "never", old events)
//   repeat_until     end "on": last occurrence date, YYYY-MM-DD, inclusive
//   repeat_count     end "after": total occurrences, counting the first, 1..730
//
// All dates here are plain YYYY-MM-DD calendar dates (the event's local start date);
// arithmetic is done at UTC noon so daylight-saving never shifts a day.

export type RepeatFreq = "none" | "daily" | "weekly" | "monthly" | "yearly";
export type RepeatEnd = "never" | "on" | "after";
export type MonthlyMode = "day" | "weekday";

export interface RepeatRule {
  freq: RepeatFreq;
  interval: number;
  days: number[] | null;
  monthly: MonthlyMode | null;
  end: RepeatEnd;
  until: string | null;
  count: number | null;
}

export const REPEAT_FREQS: RepeatFreq[] = ["none", "daily", "weekly", "monthly", "yearly"];
export const MAX_INTERVAL = 99; // same cap as Google's custom dialog
export const MAX_COUNT = 730; // same cap Google puts on "after N occurrences"

export const noRepeat = (): RepeatRule => ({ freq: "none", interval: 1, days: null, monthly: null, end: "never", until: null, count: null });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isYmd = (s: unknown): s is string => typeof s === "string" && DATE_RE.test(s) && ymdOf(parse(s)) === s;

function parse(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}
function ymdOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}
export function addDaysYmd(ymd: string, n: number): string {
  const d = parse(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return ymdOf(d);
}
/** Whole days from a to b (b - a). */
const diffDays = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000);
export const weekdayOf = (ymd: string) => parse(ymd).getUTCDay(); // 0 = Sunday
const lastDayOfMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/**
 * Which occurrence of its weekday a date is in its month: 1..4, or -1 for the last one.
 * Like Google, a date that is the last of its weekday (even the 4th) counts as "last",
 * so "Monthly on the last Friday" stays the last Friday in 5-Friday months too.
 */
export function weekdayOrdinal(ymd: string): 1 | 2 | 3 | 4 | -1 {
  const d = parse(ymd);
  if (d.getUTCDate() + 7 > lastDayOfMonth(d.getUTCFullYear(), d.getUTCMonth())) return -1;
  return Math.ceil(d.getUTCDate() / 7) as 1 | 2 | 3 | 4;
}

/** The date of the ordinal-th `weekday` in a month (ordinal -1 = last), or null if there is none. */
function nthWeekday(y: number, m0: number, weekday: number, ordinal: number): string | null {
  const last = lastDayOfMonth(y, m0);
  if (ordinal === -1) {
    const lastDow = new Date(Date.UTC(y, m0, last, 12)).getUTCDay();
    return ymdOf(new Date(Date.UTC(y, m0, last - ((lastDow - weekday + 7) % 7), 12)));
  }
  const firstDow = new Date(Date.UTC(y, m0, 1, 12)).getUTCDay();
  const day = 1 + ((weekday - firstDow + 7) % 7) + (ordinal - 1) * 7;
  return day <= last ? ymdOf(new Date(Date.UTC(y, m0, day, 12))) : null;
}

const intIn = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const cleanDays = (v: unknown): number[] | null => {
  if (!Array.isArray(v)) return null;
  const days = [...new Set(v.filter((d) => intIn(d, 0, 6) !== null) as number[])].sort((a, b) => a - b);
  return days.length ? days : null;
};

/** Tolerant read of a stored event's repeat fields (old events only have `repeat`). */
export function ruleFromFields(o: Record<string, any> | null | undefined): RepeatRule {
  if (!o) return noRepeat();
  const freq = (REPEAT_FREQS as string[]).includes(o.repeat) ? (o.repeat as RepeatFreq) : "none";
  if (freq === "none") return noRepeat();
  const end: RepeatEnd = o.repeat_end === "on" && isYmd(o.repeat_until) ? "on" : o.repeat_end === "after" && intIn(o.repeat_count, 1, MAX_COUNT) ? "after" : "never";
  return {
    freq,
    interval: intIn(o.repeat_interval, 1, MAX_INTERVAL) ?? 1,
    days: freq === "weekly" ? cleanDays(o.repeat_days) : null,
    monthly: freq === "monthly" ? (o.repeat_monthly === "weekday" ? "weekday" : "day") : null,
    end,
    until: end === "on" ? o.repeat_until : null,
    count: end === "after" ? o.repeat_count : null,
  };
}

/** The flat fields to store for a rule (always all of them, so edits never leave stale values). */
export interface RepeatFields {
  repeat: RepeatFreq;
  repeat_interval: number;
  repeat_days: number[] | null;
  repeat_monthly: MonthlyMode | null;
  repeat_end: RepeatEnd;
  repeat_until: string | null;
  repeat_count: number | null;
}
export function fieldsFromRule(r: RepeatRule): RepeatFields {
  if (r.freq === "none")
    return { repeat: "none", repeat_interval: 1, repeat_days: null, repeat_monthly: null, repeat_end: "never", repeat_until: null, repeat_count: null };
  return {
    repeat: r.freq,
    repeat_interval: r.interval,
    repeat_days: r.freq === "weekly" ? r.days : null,
    repeat_monthly: r.freq === "monthly" ? r.monthly ?? "day" : null,
    repeat_end: r.end,
    repeat_until: r.end === "on" ? r.until : null,
    repeat_count: r.end === "after" ? r.count : null,
  };
}

/**
 * Strict check for saving. `startYmd` is the event's local start date when known;
 * `startSlackDays` lets the Worker (which only sees the UTC start) accept an end date
 * that is the local start date in a timezone behind UTC.
 * Returns the rule to store, or an error message.
 */
export function cleanRepeat(body: Record<string, any>, startYmd: string | null, startSlackDays = 0): RepeatRule | string {
  const freq = String(body.repeat || "none");
  if (!(REPEAT_FREQS as string[]).includes(freq)) return "Unknown repeat option.";
  if (freq === "none") return noRepeat();
  const interval = body.repeat_interval === undefined || body.repeat_interval === null ? 1 : intIn(body.repeat_interval, 1, MAX_INTERVAL);
  if (interval === null) return `Repeat every 1 to ${MAX_INTERVAL} days, weeks, months or years.`;
  let days: number[] | null = null;
  if (freq === "weekly" && body.repeat_days !== undefined && body.repeat_days !== null) {
    days = cleanDays(body.repeat_days);
    if (!days || days.length !== (body.repeat_days as unknown[]).length) return "Pick at least one day to repeat on.";
  }
  let monthly: MonthlyMode | null = null;
  if (freq === "monthly") {
    if (body.repeat_monthly === undefined || body.repeat_monthly === null || body.repeat_monthly === "day") monthly = "day";
    else if (body.repeat_monthly === "weekday") monthly = "weekday";
    else return "Unknown monthly repeat option.";
  }
  const end = String(body.repeat_end || "never");
  if (end !== "never" && end !== "on" && end !== "after") return "Unknown repeat end option.";
  let until: string | null = null;
  let count: number | null = null;
  if (end === "on") {
    if (!isYmd(body.repeat_until)) return "Pick the date the repeat ends on.";
    until = body.repeat_until;
    if (startYmd && until < addDaysYmd(startYmd, -startSlackDays)) return "The repeat can't end before the event starts.";
  }
  if (end === "after") {
    count = intIn(body.repeat_count, 1, MAX_COUNT);
    if (count === null) return `A repeat can end after 1 to ${MAX_COUNT} occurrences.`;
  }
  return { freq: freq as RepeatFreq, interval, days, monthly, end: end as RepeatEnd, until, count };
}

/** Google's preset list, as a classification of a rule (anything else is "custom"). */
export type RepeatPreset = "none" | "daily" | "weekly" | "monthly" | "yearly" | "weekdays" | "custom";
export function presetOf(r: RepeatRule): RepeatPreset {
  if (r.freq === "none") return "none";
  if (r.interval !== 1 || r.end !== "never") return "custom";
  if (r.freq === "daily") return "daily";
  if (r.freq === "weekly") {
    if (!r.days) return "weekly";
    return r.days.join(",") === "1,2,3,4,5" ? "weekdays" : "custom";
  }
  if (r.freq === "monthly") return r.monthly === "weekday" ? "monthly" : "custom"; // old "same date" monthlies show as custom
  return "yearly";
}

/** The rule behind a Google preset, for an event starting on `startYmd`. */
export function presetRule(preset: Exclude<RepeatPreset, "custom">, startYmd: string): RepeatRule {
  const base = { ...noRepeat(), interval: 1 };
  switch (preset) {
    case "none": return noRepeat();
    case "daily": return { ...base, freq: "daily" };
    case "weekly": return { ...base, freq: "weekly", days: null };
    case "weekdays": return { ...base, freq: "weekly", days: [1, 2, 3, 4, 5] };
    case "monthly": return { ...base, freq: "monthly", monthly: "weekday" };
    case "yearly": return { ...base, freq: "yearly" };
    default: void startYmd; return noRepeat();
  }
}

/**
 * Occurrence start dates of a series, in order, inside [fromYmd, toYmd).
 * `fromYmd` defaults to the series start; `toYmd` is required so "never ends" stays finite.
 * Weekly rules whose chosen days don't include the start weekday start on the next chosen
 * day (the start date is the anchor, like Google); "after N" counts those occurrences.
 */
export function occurrenceDates(rule: RepeatRule, startYmd: string, toYmd: string, fromYmd?: string): string[] {
  if (!isYmd(startYmd) || !isYmd(toYmd) || toYmd <= startYmd) return [];
  const from = fromYmd && isYmd(fromYmd) && fromYmd > startYmd ? fromYmd : startYmd;
  if (rule.freq === "none") return startYmd >= from && startYmd < toYmd ? [startYmd] : [];
  const until = rule.end === "on" && rule.until ? rule.until : null;
  const maxCount = rule.end === "after" && rule.count ? rule.count : Infinity;
  const out: string[] = [];
  let seen = 0; // occurrences so far, including ones before `from` (for "after N")
  // With an occurrence count we must walk from the start (at most MAX_COUNT of them);
  // without one we can jump straight to the period containing `from`.
  const counted = maxCount !== Infinity;
  const emit = (ymd: string): boolean => {
    // returns false when the series is over
    if (ymd < startYmd) return true;
    if (until && ymd > until) return false;
    if (ymd >= toYmd) return false;
    seen++;
    if (seen > maxCount) return false;
    if (ymd >= from) out.push(ymd);
    return seen < maxCount;
  };

  const start = parse(startYmd);
  if (rule.freq === "daily") {
    let k = counted ? 0 : Math.max(0, Math.floor(diffDays(startYmd, from) / rule.interval));
    for (let guard = 0; guard < 20000; guard++, k++) if (!emit(addDaysYmd(startYmd, k * rule.interval))) break;
  } else if (rule.freq === "weekly") {
    const days = rule.days?.length ? rule.days : [start.getUTCDay()];
    const firstSunday = addDaysYmd(startYmd, -start.getUTCDay()); // weeks are anchored on the start week
    let k = 0;
    if (!counted) {
      const weeks = Math.floor(diffDays(firstSunday, from) / 7);
      k = Math.max(0, Math.floor(weeks / rule.interval) - 1);
    }
    outer: for (let guard = 0; guard < 20000; guard++, k++) {
      const sunday = addDaysYmd(firstSunday, k * rule.interval * 7);
      if (sunday >= toYmd && days.every((d) => addDaysYmd(sunday, d) >= toYmd)) break;
      for (const d of days) if (!emit(addDaysYmd(sunday, d))) break outer;
    }
  } else if (rule.freq === "monthly") {
    const ordinal = weekdayOrdinal(startYmd);
    const weekday = start.getUTCDay();
    const monthDiff = (a: string, b: string) => {
      const x = parse(a), y = parse(b);
      return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth());
    };
    let k = counted ? 0 : Math.max(0, Math.floor(monthDiff(startYmd, from) / rule.interval) - 1);
    for (let guard = 0; guard < 20000; guard++, k++) {
      const total = start.getUTCMonth() + k * rule.interval;
      const y = start.getUTCFullYear() + Math.floor(total / 12);
      const m0 = ((total % 12) + 12) % 12;
      let ymd: string | null;
      if (rule.monthly === "weekday") ymd = nthWeekday(y, m0, weekday, ordinal);
      else ymd = start.getUTCDate() <= lastDayOfMonth(y, m0) ? ymdOf(new Date(Date.UTC(y, m0, start.getUTCDate(), 12))) : null; // Jan 31 → no Feb occurrence (as before)
      if (!ymd) {
        if (ymdOf(new Date(Date.UTC(y, m0, 1, 12))) >= toYmd) break;
        continue;
      }
      if (!emit(ymd)) break;
    }
  } else {
    // yearly
    let k = counted ? 0 : Math.max(0, Math.floor((parse(from).getUTCFullYear() - start.getUTCFullYear()) / rule.interval) - 1);
    for (let guard = 0; guard < 20000; guard++, k++) {
      const y = start.getUTCFullYear() + k * rule.interval;
      if (start.getUTCDate() > lastDayOfMonth(y, start.getUTCMonth())) {
        if (y > parse(toYmd).getUTCFullYear()) break;
        continue; // Feb 29 in a non-leap year
      }
      if (!emit(ymdOf(new Date(Date.UTC(y, start.getUTCMonth(), start.getUTCDate(), 12))))) break;
    }
  }
  return out;
}

/** Does the series have an occurrence starting on `ymd`? */
export function occursOnDate(rule: RepeatRule, startYmd: string, ymd: string): boolean {
  if (!isYmd(ymd) || ymd < startYmd) return false;
  return occurrenceDates(rule, startYmd, addDaysYmd(ymd, 1), ymd).includes(ymd);
}
