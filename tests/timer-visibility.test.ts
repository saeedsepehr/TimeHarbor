import test from "node:test";
import assert from "node:assert/strict";
import {
  account,
  defaultConfig,
  evaluate,
  freshState,
  limitOverview,
  pausesUsedToday,
  startPause,
} from "../src/core.ts";
import type { Config } from "../src/core.ts";
import { badgeFor, pendingWarning } from "../src/activity-policy.ts";

function setup(): Config {
  const c = defaultConfig();
  c.profiles[0]!.breakEveryMinutes = 0;
  c.rules = [
    {
      id: "yt",
      host: "youtube.com",
      mode: "limit",
      minutes: 300,
      reset: "period",
      hours: 5,
      profileId: "balanced",
    },
    {
      id: "ig",
      host: "instagram.com",
      mode: "limit",
      minutes: 10,
      reset: "daily",
      hours: 24,
      profileId: "balanced",
    },
    {
      id: "bad",
      host: "casino.example",
      mode: "block",
      minutes: 1,
      reset: "daily",
      hours: 24,
      profileId: "balanced",
    },
  ];
  return c;
}
const start = new Date(2026, 0, 5, 9).getTime();

test("verdict and overview report used, allowance, remaining and reset for every limit", () => {
  const c = setup(),
    s = freshState();
  account(c, s, "youtube.com", start, start + 3 * 3_600_000, false);
  account(c, s, "instagram.com", start, start + 600_000, false);
  const now = start + 3 * 3_600_000;
  const v = evaluate(c, s, "www.youtube.com", now);
  assert.equal(v.allowanceMs, 300 * 60_000);
  assert.equal(v.usedMs, 3 * 3_600_000);
  assert.equal(v.leftMs, 2 * 3_600_000);
  assert.equal(v.resetAt, start + 5 * 3_600_000);
  const overview = limitOverview(c, s, now);
  assert.deepEqual(
    overview.map((l) => [l.host, l.status]),
    [
      ["instagram.com", "expired"],
      ["youtube.com", "ok"],
      ["casino.example", "blocked"],
    ],
  );
  assert.equal(overview[2]!.allowanceMs, null);
  assert.equal(overview[2]!.leftMs, null);
});

test("a limit with ten minutes or less is running low", () => {
  const c = setup(),
    s = freshState();
  account(c, s, "youtube.com", start, start + 291 * 60_000, false);
  const yt = limitOverview(c, s, start + 291 * 60_000).find(
    (l) => l.ruleId === "yt",
  );
  assert.equal(yt?.status, "low");
});

test("a parent can pause before the allowance runs out; the pause stops quota counting", () => {
  const c = setup(),
    s = freshState();
  account(c, s, "youtube.com", start, start + 60_000, false);
  startPause(c, s, 30, start + 60_000);
  assert.equal(s.pauseUntil, start + 31 * 60_000);
  assert.equal(pausesUsedToday(c, s, start + 60_000), 1);
  account(c, s, "youtube.com", start + 60_000, start + 31 * 60_000, true);
  assert.equal(
    evaluate(c, s, "youtube.com", start + 31 * 60_000).usedMs,
    60_000,
  );
  assert.throws(() => startPause(c, s, 30, start + 120_000), /PAUSE_ACTIVE/);
});

test("pause enforces durations, the daily allowance and the disabled switch", () => {
  const c = setup(),
    s = freshState();
  assert.throws(() => startPause(c, s, 7, start), /duration/);
  c.pauseMaxPerDay = 1;
  startPause(c, s, 5, start);
  assert.throws(() => startPause(c, s, 5, start + 600_000), /PAUSE_LIMIT/);
  // A new calendar day restores the allowance.
  startPause(c, s, 5, start + 86_400_000);
  c.pauseEnabled = false;
  assert.throws(() => startPause(c, s, 5, start + 2 * 86_400_000), /DISABLED/);
});

test("pause allowance follows the configured time zone, not the machine's", () => {
  const c = setup(),
    s = freshState();
  c.timeZone = "Asia/Tehran";
  c.pauseMaxPerDay = 1;
  // 21:00 UTC is already the next day in Tehran (UTC+3:30).
  const evening = Date.UTC(2026, 0, 5, 21);
  startPause(c, s, 5, Date.UTC(2026, 0, 5, 10));
  assert.equal(pausesUsedToday(c, s, evening), 0);
  startPause(c, s, 5, evening);
});

test("low-time warnings fire once per mark and only the smallest crossed mark", () => {
  assert.equal(pendingWarning(null, undefined), null);
  assert.equal(pendingWarning(11 * 60_000, undefined), null);
  assert.equal(pendingWarning(10 * 60_000, undefined), 10);
  assert.equal(pendingWarning(9 * 60_000, 10), null);
  assert.equal(pendingWarning(5 * 60_000, 10), 5);
  assert.equal(pendingWarning(3 * 60_000, undefined), 5);
  assert.equal(pendingWarning(30_000, 5), 1);
  assert.equal(pendingWarning(30_000, 1), null);
  assert.equal(pendingWarning(0, undefined), null);
});

test("toolbar badge shows remaining time, pause and expiry", () => {
  const c = setup(),
    s = freshState();
  const fresh = evaluate(c, s, "youtube.com", start);
  assert.equal(badgeFor(fresh, false).text, "5h");
  assert.equal(badgeFor(fresh, true).text, "II");
  account(c, s, "instagram.com", start, start + 6 * 60_000, false);
  const low = evaluate(c, s, "instagram.com", start + 6 * 60_000);
  assert.deepEqual(badgeFor(low, false), { text: "4m", color: "#b9741a" });
  account(
    c,
    s,
    "instagram.com",
    start + 6 * 60_000,
    start + 20 * 60_000,
    false,
  );
  assert.equal(
    badgeFor(evaluate(c, s, "instagram.com", start + 20 * 60_000), false).text,
    "0",
  );
  assert.equal(
    badgeFor(evaluate(c, s, "casino.example", start), false).text,
    "×",
  );
  assert.equal(badgeFor(evaluate(c, s, "example.org", start), false).text, "");
});

test("both builds make the lock page web-accessible so redirects are not dropped", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile("scripts/build.mjs", "utf8");
  const shared = source.slice(
    0,
    source.indexOf("...(chromium\n    ? {\n        minimum_chrome_version"),
  );
  assert.match(shared, /web_accessible_resources[\s\S]*ui\/blocked\.html/);
});

test("the next policy deadline covers pause end, break end and exhausted-allowance reset", async () => {
  const { nextDeadline } = await import("../src/core.ts");
  const c = setup(),
    s = freshState();
  assert.equal(nextDeadline(c, s, start), null);
  account(c, s, "instagram.com", start, start + 600_000, false);
  const midnight = new Date(2026, 0, 6).getTime();
  assert.equal(nextDeadline(c, s, start + 600_000), midnight);
  startPause(c, s, 30, start + 600_000);
  assert.equal(nextDeadline(c, s, start + 600_000), start + 2_400_000);
  // A running (not exhausted) allowance has no deadline of its own.
  const fresh = freshState();
  account(c, fresh, "youtube.com", start, start + 60_000, false);
  assert.equal(nextDeadline(c, fresh, start + 60_000), null);
});
