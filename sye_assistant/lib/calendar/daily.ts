import { env } from "@/env";
import { addDays, todayKey } from "@/lib/reminders/dates";
import { listEvents, type GoogleEvent } from "./google";

// One event as the morning email shows it. `time` is already formatted in
// APP_TIME_ZONE — "9:30 AM – 10:00 AM EST", or "All day".
export type CalendarEvent = { time: string; title: string; location: string };

// What the email's calendar section renders:
// - "off": the calendar env vars aren't set — the section is omitted.
// - "error": the Google call failed — the section says so; the rest still sends.
// - "ok": today's events, all-day first, then by start time (may be empty).
export type CalendarDigest =
  | { status: "off" }
  | { status: "error" }
  | { status: "ok"; events: CalendarEvent[] };

// Today's events (in APP_TIME_ZONE) from GOOGLE_CALENDAR_ID. Never throws: this
// is the digest's only call to an outside service, and a throw in the cron route
// would mean no morning email at all.
export async function getCalendarDigest(
  now: Date = new Date(),
): Promise<CalendarDigest> {
  const keyJson = env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const calendarId = env.GOOGLE_CALENDAR_ID;
  if (!keyJson || !calendarId) return { status: "off" };

  const today = todayKey(now);
  try {
    const items = await listEvents({
      keyJson,
      calendarId,
      timeMin: startOfDay(today),
      timeMax: startOfDay(addDays(today, 1)),
    });
    const kept = items.filter((e) => !isDeclined(e));
    // Google resolves all-day dates in the calendar's own timezone, which may
    // not be APP_TIME_ZONE — so re-check them against today's date key.
    const allDay = kept.filter(
      (e) => e.start.date && e.end.date && e.start.date <= today && today < e.end.date,
    );
    const timed = kept.filter((e) => e.start.dateTime);
    return { status: "ok", events: [...allDay, ...timed].map(toCalendarEvent) };
  } catch (err) {
    console.error("Calendar fetch failed:", err);
    return { status: "error" };
  }
}

// Invitations the calendar's owner declined still come back from the API.
function isDeclined(e: GoogleEvent): boolean {
  return e.attendees?.some((a) => a.self && a.responseStatus === "declined") ?? false;
}

const timeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: env.APP_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});

// Same, plus the zone ("10:00 AM EST"), so the email can't be misread as local
// time when it's opened somewhere else.
const zonedTimeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: env.APP_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

function toCalendarEvent(e: GoogleEvent): CalendarEvent {
  return {
    time: timeLabel(e),
    title: e.summary?.trim() || "(No title)",
    location: e.location?.trim() ?? "",
  };
}

// Start and end are formatted separately rather than with formatRange, which
// adds full dates when an event crosses midnight. The zone goes on the end only.
function timeLabel(e: GoogleEvent): string {
  if (!e.start.dateTime || !e.end.dateTime) return "All day";
  const start = new Date(e.start.dateTime);
  const end = new Date(e.end.dateTime);
  const endLabel = zonedTimeFormat.format(end);
  return timeFormat.format(start) === timeFormat.format(end)
    ? endLabel
    : `${timeFormat.format(start)} – ${endLabel}`;
}

// Offset of APP_TIME_ZONE from UTC at instant `at` (ms): the wall-clock time
// there, read back as if it were UTC, minus the instant itself.
function zoneOffsetMs(at: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: env.APP_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(at)
      .map((part) => [part.type, Number(part.value)]),
  );
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(at / 1000) * 1000;
}

// The instant local midnight begins on `key` (YYYY-MM-DD) in APP_TIME_ZONE.
// Guess using the offset at UTC midnight, then correct with the offset at the
// guess — the second pass is what makes DST-change days come out right.
function startOfDay(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d);
  const guess = utcMidnight - zoneOffsetMs(utcMidnight);
  return new Date(utcMidnight - zoneOffsetMs(guess));
}
