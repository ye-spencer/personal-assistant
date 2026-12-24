import { NextResponse } from "next/server";
import { env } from "@/env";
import { getCalendarDigest } from "@/lib/calendar/daily";
import { emailService } from "@/lib/email/service";
import { getLessonsOfTheDay } from "@/lib/lessons/daily";
import { getBirthdayDigest, getRandomReachoutable } from "@/lib/people/daily";
import { getRemindersDueToday, purgePastReminders } from "@/lib/reminders/daily";
import { getRecurringDueToday } from "@/lib/reminders/recurring";

// Vercel Cron hits this with `Authorization: Bearer <CRON_SECRET>`. Same route
// can be invoked manually from a terminal with curl for testing.
export async function GET(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (authHeader !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  // Independent reads, so run them together — the calendar's Google round
  // trips then overlap the DB queries instead of adding to them.
  const [calendar, dailyLessons, birthdays, dueReminders, recurringDue, reachOut] =
    await Promise.all([
      // Never throws — a calendar outage shows as a note in the email, not a
      // missing email.
      getCalendarDigest(now),
      getLessonsOfTheDay(),
      getBirthdayDigest(now),
      getRemindersDueToday(now),
      getRecurringDueToday(now),
      getRandomReachoutable(),
    ]);
  // One-off and recurring reminders that fire today share the same email
  // section — merge them (one-offs first, then recurring).
  const remindersForEmail = [...dueReminders, ...recurringDue];
  await emailService.sendMorningDigest({
    calendar,
    lessons: dailyLessons,
    birthdays,
    reminders: remindersForEmail,
    reachOut,
    date: now,
  });

  // Clean up after the email is sent: today's reminders were just delivered,
  // and anything strictly before today is now past and can be removed.
  const purged = await purgePastReminders(now);

  return NextResponse.json({
    ok: true,
    sentAt: now.toISOString(),
    calendar: calendar.status,
    calendarEvents: calendar.status === "ok" ? calendar.events.length : 0,
    lessonIds: dailyLessons.map((l) => l.id),
    birthdaysSoon: birthdays.soon.length,
    giftBirthdaysUpcoming: birthdays.giftingUpcoming.length,
    remindersDue: dueReminders.length,
    recurringRemindersDue: recurringDue.length,
    remindersPurged: purged,
    reachOutId: reachOut?.id ?? null,
  });
}
