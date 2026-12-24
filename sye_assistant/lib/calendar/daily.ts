import { env } from "@/env";
import { addDays, todayKey } from "@/lib/reminders/dates";
import { listEvents, type GoogleEvent } from "./google";

// One event as the morning email shows it. `time` is already formatted in
// APP_TIME_ZONE — "9:30 AM – 10:00 AM EST", or "All day".
export type CalendarEvent = { time: string; title: string; location: string };

// What the email's calendar section renders:
// - "off": neither calendar env var is set — the section is omitted.
// - "error": the Google call failed, or only one env var is set — the section
//   says so; the rest still sends.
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
  if (!keyJson && !calendarId) return { status: "off" };
  // One without the other is a setup mistake, not a choice — surface it rather
  // than silently dropping the section.
  if (!keyJson || !calendarId) {
    console.error(
      "Calendar is half-configured: set both GOOGLE_SERVICE_ACCOUNT_KEY and GOOGLE_CALENDAR_ID, or neither.",
    );
    return { status: "error" };
  }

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
    return {
      status: "ok",
      events: [...allDay, ...timed].map((e) => toCalendarEvent(e, today)),
    };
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

// "Dec 21" — prefixed to a time that isn't today.
const dayFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: env.APP_TIME_ZONE,
  month: "short",
  day: "numeric",
});

function toCalendarEvent(e: GoogleEvent, today: string): CalendarEvent {
  return {
    time: timeLabel(e, today),
    title: e.summary?.trim() || "(No title)",
    location: e.location?.trim() ?? "",
  };
}

// Start and end are formatted separately rather than with formatRange, which
// dates both ends once an event crosses midnight. Here a bare time means today,
// and only a start or end on another day gets its date: "Dec 21, 3:00 PM –
// 11:00 AM EST", "10:00 PM – Dec 24, 1:00 AM EST". The zone goes on the end,
// and on the start too when they differ (an event spanning a DST change).
function timeLabel(e: GoogleEvent, today: string): string {
  if (!e.start.dateTime || !e.end.dateTime) return "All day";
  const start = new Date(e.start.dateTime);
  const end = new Date(e.end.dateTime);
  // An end at exactly midnight still closes out today: "10:00 PM – 12:00 AM".
  const endDay = todayKey(new Date(end.getTime() - 1));
  const endLabel = withDay(end, endDay !== today, zonedTimeFormat);
  if (start.getTime() === end.getTime()) return endLabel;
  const startFormat =
    zoneName(start) === zoneName(end) ? timeFormat : zonedTimeFormat;
  const startLabel = withDay(start, todayKey(start) !== today, startFormat);
  return `${startLabel} – ${endLabel}`;
}

function withDay(at: Date, showDay: boolean, format: Intl.DateTimeFormat): string {
  return showDay ? `${dayFormat.format(at)}, ${format.format(at)}` : format.format(at);
}

// "EST" / "EDT" at instant `at`.
function zoneName(at: Date): string | undefined {
  return zonedTimeFormat
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value;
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
