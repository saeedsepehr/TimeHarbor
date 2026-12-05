import type { Language, Verdict } from "./core.ts";
export function browserLanguage(locale: string): Language {
  const base = locale.toLowerCase().split(/[-_]/)[0];
  return ["en", "fa", "ar", "es", "fr", "de", "zh"].includes(base ?? "")
    ? (base as Language)
    : "en";
}
export function chargeEnd(
  sample: {
    visible?: boolean;
    playing: boolean;
    received: number;
    lastActivity: number;
  },
  foreground: boolean,
  from: number,
  now: number,
  idleMinutes: number,
): number {
  if (!foreground || sample.visible !== true) return from;
  return Math.max(
    from,
    Math.min(
      now,
      sample.received + 15000,
      sample.playing ? now : sample.lastActivity + idleMinutes * 60000,
    ),
  );
}
import { profileFor, resolveRule } from "./core.ts";
import type { Config } from "./core.ts";

export function usageReminderInterval(
  config: Config,
  host: string,
  foreground: boolean,
  blocked: boolean,
  now: number,
  pauseUntil: number,
): number | null {
  const rule = resolveRule(config, host);
  if (
    !rule ||
    rule.mode !== "limit" ||
    !foreground ||
    blocked ||
    now < pauseUntil
  )
    return null;
  return profileFor(config, rule).reminderMinutes * 60_000;
}
/** Minutes-left marks at which the visible page shows a heads-up. */
export const WARNING_MINUTES = [10, 5, 1] as const;
/**
 * Returns the warning mark to show now, or null. `lastMark` is the mark already
 * shown for this allowance window (undefined when none). Entering the window
 * already below several marks shows only the smallest one.
 */
export function pendingWarning(
  leftMs: number | null,
  lastMark: number | undefined,
): number | null {
  if (leftMs === null || leftMs <= 0) return null;
  const crossed = WARNING_MINUTES.filter((m) => leftMs <= m * 60_000);
  const mark = crossed.at(-1);
  if (mark === undefined) return null;
  return lastMark === undefined || mark < lastMark ? mark : null;
}
export interface Badge {
  text: string;
  color: string;
}
/** Toolbar badge for one tab: remaining allowance at a glance. */
export function badgeFor(v: Verdict | null, paused: boolean): Badge {
  if (!v || !v.ruleId) return { text: "", color: "#5850ce" };
  if (v.reason === "manual") return { text: "×", color: "#8f423b" };
  if (v.reason === "break") return { text: "☕", color: "#6053bf" };
  if (v.leftMs === null) return { text: "", color: "#5850ce" };
  if (paused) return { text: "II", color: "#4f6f8f" };
  if (v.leftMs <= 0) return { text: "0", color: "#b8483f" };
  const minutes = Math.ceil(v.leftMs / 60_000);
  if (minutes >= 60)
    return { text: `${Math.floor(minutes / 60)}h`, color: "#5850ce" };
  return {
    text: `${minutes}m`,
    color: minutes <= 10 ? "#b9741a" : "#5850ce",
  };
}
