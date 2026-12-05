import { zonedDay, zonedNextMidnight, validTimeZone } from "./calendar.ts";
export type Language = "en" | "fa" | "ar" | "es" | "fr" | "de" | "zh";
export interface Profile {
  id: string;
  name: string;
  breakEveryMinutes: number;
  breakMinutes: number;
  scope: "site" | "all";
  required: boolean;
  allowSkipBreak: boolean;
  checklist: string[];
  backgroundMedia: boolean;
  idleMinutes: number;
  reminderMinutes: number;
}
export interface Rule {
  id: string;
  host: string;
  mode: "limit" | "block";
  minutes: number;
  reset: "daily" | "period";
  hours: number;
  profileId: string;
}
export interface Config {
  version: 1;
  language: Language;
  languageMode?: "browser" | "manual";
  timeZone?: string;
  reportScope: "selected" | "all";
  retentionDays: number;
  pauseEnabled: boolean;
  pauseMaxPerDay: number;
  rules: Rule[];
  profiles: Profile[];
}
export interface SiteState {
  windowStart: number | null;
  usedMs: number;
  streakMs: number;
  breakUntil: number;
  awaitingChecks: boolean;
  checks?: number[];
}
export interface BreakRecord {
  host: string;
  profileId: string;
  startedAt: number;
  endedAt: number;
  checklist: string[];
  checked: string[];
  skipped: boolean;
}
export interface Usage {
  usedMs: number;
  pausedMs: number;
}
export interface State {
  sites: Record<string, SiteState>;
  days: Record<string, Record<string, Usage>>;
  pauseUntil: number;
  pauseDay: string;
  pauseCount: number;
  breaks?: BreakRecord[];
  segments?: UsageSegment[];
}
export interface UsageSegment {
  host: string;
  from: number;
  to: number;
  paused: boolean;
}
export interface Verdict {
  blocked: boolean;
  reason: "none" | "manual" | "quota" | "break";
  host: string;
  ruleId: string | null;
  usedMs: number;
  leftMs: number | null;
  allowanceMs: number | null;
  resetAt: number | null;
  breakUntil: number;
  needsChecklist: boolean;
  checklist: string[];
  checklistRequired: boolean;
  allowSkip: boolean;
  checks: number[];
}
export const PAUSE_MINUTES = [5, 15, 30, 60, 120, 180, 240] as const;
export function defaultConfig(language: Language = "en"): Config {
  return {
    version: 1,
    language,
    languageMode: "browser",
    reportScope: "selected",
    retentionDays: 90,
    pauseEnabled: true,
    pauseMaxPerDay: 3,
    rules: [],
    profiles: [
      {
        id: "balanced",
        name: language === "fa" ? "متعادل" : "Balanced",
        breakEveryMinutes: 30,
        breakMinutes: 5,
        scope: "site",
        required: false,
        allowSkipBreak: false,
        checklist:
          language === "fa"
            ? ["آب بخور", "کمی قدم بزن", "حرکات کششی انجام بده"]
            : ["Drink water", "Take a walk", "Stretch"],
        backgroundMedia: false,
        idleMinutes: 5,
        reminderMinutes: 10,
      },
    ],
  };
}
export function freshState(): State {
  return {
    sites: {},
    days: {},
    pauseUntil: 0,
    pauseDay: "",
    pauseCount: 0,
    breaks: [],
  };
}
export function normalizeHost(input: string): string {
  const u = new URL(input.includes("://") ? input : `https://${input}`);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw Error("Invalid website");
  const h = u.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.$/, "");
  if (
    !h ||
    (!h.includes(".") && h !== "localhost") ||
    h.length > 253 ||
    !/^[a-z0-9.-]+$/.test(h) ||
    h.split(".").some((p) => !p || p.startsWith("-") || p.endsWith("-"))
  )
    throw Error("Invalid domain");
  return h;
}
export function dayKey(at: number, timeZone?: string): string {
  if (timeZone) return zonedDay(at, timeZone);
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function nextMidnight(at: number, timeZone?: string): number {
  if (timeZone) return zonedNextMidnight(at, timeZone);
  const d = new Date(at);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}
export function resolveRule(c: Config, host: string): Rule | undefined {
  return c.rules
    .filter((r) => host === r.host || host.endsWith(`.${r.host}`))
    .sort((a, b) => b.host.length - a.host.length)[0];
}
export function profileFor(c: Config, r: Rule): Profile {
  const p = c.profiles.find((p) => p.id === r.profileId);
  if (!p) throw Error("Missing profile");
  return p;
}
export function siteFor(s: State, r: Rule): SiteState {
  return (s.sites[r.id] ??= {
    windowStart: null,
    usedMs: 0,
    streakMs: 0,
    breakUntil: 0,
    awaitingChecks: false,
  });
}
function syncWindow(
  r: Rule,
  st: SiteState,
  at: number,
  timeZone?: string,
): number | null {
  if (st.windowStart === null)
    return r.reset === "daily" ? nextMidnight(at, timeZone) : null;
  const end =
    r.reset === "daily"
      ? nextMidnight(st.windowStart, timeZone)
      : st.windowStart + r.hours * 3_600_000;
  if (at >= end || at < st.windowStart) {
    st.windowStart = null;
    st.usedMs = 0;
    return r.reset === "daily" ? nextMidnight(at, timeZone) : null;
  }
  return end;
}
export function evaluate(
  c: Config,
  s: State,
  host: string,
  now: number,
): Verdict {
  const r = resolveRule(c, host);
  const result: Verdict = {
    blocked: false,
    reason: "none",
    host: r?.host ?? host,
    ruleId: r?.id ?? null,
    usedMs: 0,
    leftMs: null,
    allowanceMs: null,
    resetAt: null,
    breakUntil: 0,
    needsChecklist: false,
    checklist: [],
    checklistRequired: false,
    allowSkip: false,
    checks: [],
  };
  if (r) {
    const st = siteFor(s, r);
    result.resetAt = syncWindow(r, st, now, c.timeZone);
    result.usedMs = st.usedMs;
    result.leftMs = Math.max(0, r.minutes * 60_000 - st.usedMs);
    result.allowanceMs = r.minutes * 60_000;
    if (r.mode === "block")
      return {
        ...result,
        leftMs: null,
        allowanceMs: null,
        blocked: true,
        reason: "manual",
      };
  }
  for (const owner of c.rules) {
    if (owner.mode === "block") continue;
    const st = siteFor(s, owner),
      p = profileFor(c, owner);
    if (st.breakUntil > 0 && (owner.id === r?.id || p.scope === "all"))
      return {
        ...result,
        ruleId: owner.id,
        blocked: true,
        reason: "break",
        breakUntil: st.breakUntil,
        needsChecklist: p.required && now >= st.breakUntil,
        checklist: p.checklist,
        checklistRequired: p.required,
        allowSkip: p.allowSkipBreak ?? false,
        checks: st.checks ?? [],
      };
  }
  if (s.pauseUntil > now) return result;
  if (r && result.leftMs === 0)
    return { ...result, blocked: true, reason: "quota" };
  return result;
}
export interface LimitStatus {
  ruleId: string;
  host: string;
  mode: Rule["mode"];
  reset: Rule["reset"];
  hours: number;
  status: "ok" | "low" | "expired" | "break" | "blocked";
  usedMs: number;
  allowanceMs: number | null;
  leftMs: number | null;
  resetAt: number | null;
  breakUntil: number;
}
/** Minutes-left threshold below which a limit is shown as running low. */
export const LOW_TIME_MS = 10 * 60_000;
/** Read-only snapshot of every configured website rule for the popup overview. */
export function limitOverview(c: Config, s: State, now: number): LimitStatus[] {
  return c.rules
    .map((r): LimitStatus => {
      const v = evaluate(c, s, r.host, now);
      const status: LimitStatus["status"] =
        v.reason === "manual"
          ? "blocked"
          : v.reason === "break"
            ? "break"
            : v.leftMs === 0
              ? "expired"
              : v.leftMs !== null && v.leftMs <= LOW_TIME_MS
                ? "low"
                : "ok";
      return {
        ruleId: r.id,
        host: r.host,
        mode: r.mode,
        reset: r.reset,
        hours: r.hours,
        status,
        usedMs: v.usedMs,
        allowanceMs: v.allowanceMs,
        leftMs: v.leftMs,
        resetAt: v.resetAt,
        breakUntil: v.breakUntil,
      };
    })
    .sort(
      (a, b) =>
        Number(a.mode === "block") - Number(b.mode === "block") ||
        (a.leftMs ?? Infinity) - (b.leftMs ?? Infinity) ||
        a.host.localeCompare(b.host),
    );
}
/**
 * The next moment the blocking policy changes on its own: a pause or break
 * ending, or an exhausted allowance resetting. Used to schedule a wake-up so
 * network rules and open tabs follow the deadline instead of a polling cycle.
 */
export function nextDeadline(c: Config, s: State, now: number): number | null {
  const times: number[] = [];
  if (s.pauseUntil > now) times.push(s.pauseUntil);
  for (const r of c.rules) {
    if (r.mode === "block") continue;
    const st = s.sites[r.id];
    if (st && st.breakUntil > now) times.push(st.breakUntil);
    const v = evaluate(c, s, r.host, now);
    if (v.leftMs === 0 && v.resetAt && v.resetAt > now) times.push(v.resetAt);
  }
  return times.length ? Math.min(...times) : null;
}
/** Pauses used today, counted on the configured calendar. */
export function pausesUsedToday(c: Config, s: State, now: number): number {
  return s.pauseDay === dayKey(now, c.timeZone) ? s.pauseCount : 0;
}
/**
 * Starts a global timer pause. PIN verification happens in the caller; this
 * enforces the duration whitelist, the daily allowance and a single active pause.
 */
export function startPause(
  c: Config,
  s: State,
  minutes: unknown,
  now: number,
): void {
  if (!c.pauseEnabled) throw Error("PAUSE_DISABLED");
  if (!PAUSE_MINUTES.includes(minutes as (typeof PAUSE_MINUTES)[number]))
    throw Error("Invalid pause duration");
  if (s.pauseUntil > now) throw Error("PAUSE_ACTIVE");
  const today = dayKey(now, c.timeZone);
  if (s.pauseDay !== today) {
    s.pauseDay = today;
    s.pauseCount = 0;
  }
  if (s.pauseCount >= c.pauseMaxPerDay) throw Error("PAUSE_LIMIT");
  s.pauseCount++;
  s.pauseUntil = now + Number(minutes) * 60_000;
}
export function updateBreakChecks(
  c: Config,
  s: State,
  ruleId: string,
  checks: unknown,
  now: number,
): void {
  const r = c.rules.find((r) => r.id === ruleId);
  if (!r) throw Error("Unknown rule");
  const st = siteFor(s, r),
    p = profileFor(c, r);
  if (!st.breakUntil) throw Error("No active break");
  if (p.required && now < st.breakUntil) throw Error("Break is not finished");
  if (
    !Array.isArray(checks) ||
    checks.length > p.checklist.length ||
    !checks.every(
      (i) => Number.isInteger(i) && i >= 0 && i < p.checklist.length,
    ) ||
    new Set(checks).size !== checks.length
  )
    throw Error("Invalid checklist");
  st.checks = [...checks] as number[];
}
function finishBreak(
  c: Config,
  s: State,
  r: Rule,
  now: number,
  skipped: boolean,
): void {
  const st = siteFor(s, r),
    p = profileFor(c, r);
  (s.breaks ??= []).push({
    host: r.host,
    profileId: p.id,
    startedAt: st.breakUntil - p.breakMinutes * 60_000,
    endedAt: now,
    checklist: [...p.checklist],
    checked: (st.checks ?? [])
      .map((i) => p.checklist[i])
      .filter((text): text is string => text !== undefined),
    skipped,
  });
  st.breakUntil = 0;
  st.awaitingChecks = false;
  st.streakMs = 0;
  st.checks = [];
}
export function skipBreak(
  c: Config,
  s: State,
  ruleId: string,
  now: number,
): void {
  const r = c.rules.find((r) => r.id === ruleId);
  if (!r) throw Error("Unknown rule");
  if (!profileFor(c, r).allowSkipBreak)
    throw Error("Skipping this break is not allowed");
  if (!siteFor(s, r).breakUntil) throw Error("No active break");
  finishBreak(c, s, r, now, true);
}
export function acknowledgeBreak(
  c: Config,
  s: State,
  ruleId: string,
  checks: unknown,
  now: number,
): void {
  const r = c.rules.find((r) => r.id === ruleId);
  if (!r) throw Error("Unknown rule");
  const st = siteFor(s, r),
    p = profileFor(c, r);
  if (!st.breakUntil || now < st.breakUntil)
    throw Error("Break is not finished");
  if (
    p.required &&
    (!Array.isArray(checks) || !p.checklist.every((_, i) => checks.includes(i)))
  )
    throw Error("Complete the checklist");
  updateBreakChecks(c, s, ruleId, checks, now);
  finishBreak(c, s, r, now, false);
}
export function account(
  c: Config,
  s: State,
  rawHost: string,
  from: number,
  to: number,
  paused: boolean,
): void {
  if (to <= from || !Number.isFinite(from) || !Number.isFinite(to)) return;
  const r = resolveRule(c, rawHost),
    host = r?.host ?? rawHost;
  if (!r && c.reportScope !== "all") return;
  let cursor = from;
  while (cursor < to) {
    const v = evaluate(c, s, rawHost, cursor);
    if (v.blocked) return;
    let end = Math.min(to, nextMidnight(cursor, c.timeZone));
    if (r) {
      const st = siteFor(s, r),
        p = profileFor(c, r);
      if (!paused) {
        if (st.windowStart === null) st.windowStart = cursor;
        const resetAt = syncWindow(r, st, cursor, c.timeZone);
        if (resetAt) end = Math.min(end, resetAt);
        end = Math.min(
          end,
          cursor + Math.max(0, r.minutes * 60_000 - st.usedMs),
        );
      }
      if (p.breakEveryMinutes > 0)
        end = Math.min(
          end,
          cursor + Math.max(0, p.breakEveryMinutes * 60_000 - st.streakMs),
        );
    }
    const ms = end - cursor;
    if (ms <= 0) return;
    const day = (s.days[dayKey(cursor, c.timeZone)] ??= {});
    const usage = (day[host] ??= { usedMs: 0, pausedMs: 0 });
    usage.usedMs += ms;
    if (paused) usage.pausedMs += ms;
    if (s.segments) {
      const last = s.segments.at(-1);
      if (
        last &&
        last.host === host &&
        last.paused === paused &&
        last.to === cursor &&
        dayKey(last.from, c.timeZone) === dayKey(cursor, c.timeZone)
      )
        last.to = end;
      else s.segments.push({ host, from: cursor, to: end, paused });
    }
    if (r) {
      const st = siteFor(s, r),
        p = profileFor(c, r);
      if (!paused) st.usedMs += ms;
      st.streakMs += ms;
      if (
        p.breakEveryMinutes > 0 &&
        st.streakMs >= p.breakEveryMinutes * 60_000
      ) {
        st.breakUntil = end + p.breakMinutes * 60_000;
        st.awaitingChecks = p.required;
        st.checks = [];
      }
    }
    cursor = end;
  }
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function safeId(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^[-\w]{1,64}$/.test(v) &&
    !["__proto__", "constructor", "prototype"].includes(v)
  );
}
function integer(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}
export function validateConfig(value: unknown): Config {
  // Upgrade 0.1 profiles conservatively; never opt existing users into skipping.
  if (record(value) && Array.isArray(value.profiles))
    value = {
      ...value,
      languageMode: value.languageMode ?? "manual",
      profiles: value.profiles.map((p) =>
        record(p)
          ? {
              ...p,
              allowSkipBreak: p.allowSkipBreak ?? false,
              backgroundMedia: false,
            }
          : p,
      ),
    };
  if (
    !record(value) ||
    value.version !== 1 ||
    (value.timeZone !== undefined && !validTimeZone(value.timeZone)) ||
    !["browser", "manual"].includes(String(value.languageMode)) ||
    !["en", "fa", "ar", "es", "fr", "de", "zh"].includes(
      String(value.language),
    ) ||
    !["selected", "all"].includes(String(value.reportScope)) ||
    !integer(value.retentionDays, 1, 3650) ||
    typeof value.pauseEnabled !== "boolean" ||
    !integer(value.pauseMaxPerDay, 0, 100) ||
    !Array.isArray(value.rules) ||
    value.rules.length > 1000 ||
    !Array.isArray(value.profiles) ||
    !value.profiles.length ||
    value.profiles.length > 100
  )
    throw Error("Invalid configuration");
  const ids = new Set<string>(),
    hosts = new Set<string>();
  for (const p of value.profiles) {
    if (
      !record(p) ||
      !safeId(p.id) ||
      ids.has(p.id) ||
      typeof p.name !== "string" ||
      !p.name.trim() ||
      p.name.length > 80 ||
      !integer(p.breakEveryMinutes, 0, 1440) ||
      !integer(p.breakMinutes, 1, 240) ||
      !["site", "all"].includes(String(p.scope)) ||
      typeof p.required !== "boolean" ||
      typeof p.allowSkipBreak !== "boolean" ||
      typeof p.backgroundMedia !== "boolean" ||
      !integer(p.idleMinutes, 1, 60) ||
      !integer(p.reminderMinutes, 1, 120) ||
      !Array.isArray(p.checklist) ||
      p.checklist.length > 12 ||
      !p.checklist.every(
        (t) => typeof t === "string" && t.trim().length > 0 && t.length <= 160,
      ) ||
      (p.required && !p.checklist.length)
    )
      throw Error("Invalid break profile");
    ids.add(p.id);
  }
  const ruleIds = new Set<string>();
  for (const r of value.rules) {
    if (
      !record(r) ||
      !safeId(r.id) ||
      ruleIds.has(r.id) ||
      typeof r.host !== "string" ||
      normalizeHost(r.host) !== r.host ||
      hosts.has(r.host) ||
      !["limit", "block"].includes(String(r.mode)) ||
      !integer(r.minutes, 1, 1440) ||
      !["daily", "period"].includes(String(r.reset)) ||
      !integer(r.hours, 1, 168) ||
      typeof r.profileId !== "string" ||
      !ids.has(r.profileId)
    )
      throw Error("Invalid website rule");
    ruleIds.add(r.id);
    hosts.add(r.host);
  }
  return structuredClone(value) as unknown as Config;
}
export function prune(c: Config, s: State, now: number): void {
  const cutoff = new Date(dayKey(now, c.timeZone) + "T12:00:00Z");
  cutoff.setUTCDate(cutoff.getUTCDate() - c.retentionDays + 1);
  const min = cutoff.toISOString().slice(0, 10);
  for (const day of Object.keys(s.days)) if (day < min) delete s.days[day];
  s.breaks = (s.breaks ?? [])
    .filter((b) => dayKey(b.endedAt, c.timeZone) >= min)
    .slice(-10000);
  if (s.segments) {
    const cutoff = now - Math.max(c.retentionDays, 8) * 86400000;
    s.segments = s.segments.filter((segment) => segment.to >= cutoff);
  }
  for (const id of Object.keys(s.sites))
    if (!c.rules.some((r) => r.id === id)) delete s.sites[id];
}
