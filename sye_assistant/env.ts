// Centralized env access. Import from here instead of reading process.env
// directly so missing config fails at startup, not at the first request that
// happens to need it.

const required = [
  "AUTH_SECRET",
  "AUTH_GOOGLE_ID",
  "AUTH_GOOGLE_SECRET",
  "ALLOWED_EMAIL",
  "DATABASE_URL",
  "MONGODB_URI",
  "RESEND_API_KEY",
  "RESEND_FROM",
  "CRON_SECRET",
] as const;

type RequiredKey = (typeof required)[number];

const missing = required.filter((k) => !process.env[k]);
if (missing.length > 0) {
  throw new Error(
    `Missing required env vars: ${missing.join(", ")}. See .env.example.`,
  );
}

export const env: Record<RequiredKey, string> & {
  APP_TIME_ZONE: string;
  MONGODB_DB: string;
  GOOGLE_SERVICE_ACCOUNT_KEY: string | undefined;
  GOOGLE_CALENDAR_ID: string | undefined;
} = {
  AUTH_SECRET: process.env.AUTH_SECRET!,
  AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID!,
  AUTH_GOOGLE_SECRET: process.env.AUTH_GOOGLE_SECRET!,
  ALLOWED_EMAIL: process.env.ALLOWED_EMAIL!.toLowerCase(),
  DATABASE_URL: process.env.DATABASE_URL!,
  // MongoDB backs the Notes tool (markdown docs). The rest of the app is Postgres.
  MONGODB_URI: process.env.MONGODB_URI!,
  RESEND_API_KEY: process.env.RESEND_API_KEY!,
  RESEND_FROM: process.env.RESEND_FROM!,
  CRON_SECRET: process.env.CRON_SECRET!,
  // IANA timezone that defines "today" for date-only features (reminders).
  // Optional — defaults to US Eastern, which matches the 10:00 UTC morning cron.
  APP_TIME_ZONE: process.env.APP_TIME_ZONE || "America/New_York",
  // Mongo database name for Notes. Optional — the URI may already name a db;
  // this defaults it when it doesn't.
  MONGODB_DB: process.env.MONGODB_DB || "sye_assistant",
  // Google Calendar section of the morning email. Optional — the section is
  // omitted when neither is set, and shows an error when only one is. The key is
  // a service account's full JSON key file; the calendar must be shared with
  // that account's email. Trimmed, since a stray newline pasted into the Vercel
  // UI would otherwise become part of the calendar ID.
  GOOGLE_SERVICE_ACCOUNT_KEY: process.env.GOOGLE_SERVICE_ACCOUNT_KEY?.trim() || undefined,
  GOOGLE_CALENDAR_ID: process.env.GOOGLE_CALENDAR_ID?.trim() || undefined,
};
