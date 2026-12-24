import { createSign } from "node:crypto";

// Minimal Google Calendar client for a service account — just the two calls the
// morning email needs (token exchange + events.list), over plain fetch. The
// `googleapis` package would do the same but is a very large dependency for it.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
// Deadline for a whole listEvents call — token exchange plus every page. Without
// one, a stalled Google connection hangs until the platform kills the cron run.
const TIMEOUT_MS = 10_000;

// The fields we use from the JSON key file downloaded from Google Cloud.
type ServiceAccountKey = { client_email: string; private_key: string };

// The subset of a Calendar API event resource that the digest reads. All-day
// events carry `date` (YYYY-MM-DD, end exclusive); timed events carry `dateTime`.
export type GoogleEvent = {
  summary?: string;
  location?: string;
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
};

// Service-account OAuth: sign a short-lived JWT with the account's private key
// and trade it for an access token. No user consent or refresh token involved —
// the calendar is shared with the service account's email instead, so nothing
// expires or needs re-authorizing.
async function getAccessToken(
  key: ServiceAccountKey,
  signal: AbortSignal,
): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const encode = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: key.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat,
    exp: iat + 3600,
  })}`;
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(key.private_key, "base64url");

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Google token exchange failed: ${res.status} ${await res.text()}`);
  }
  const { access_token } = (await res.json()) as { access_token: string };
  return access_token;
}

// Every event overlapping [timeMin, timeMax), sorted by start. `singleEvents`
// expands recurring events into their individual instances, so Google — not
// us — handles recurrence rules, skipped dates, and moved occurrences.
export async function listEvents(args: {
  keyJson: string;
  calendarId: string;
  timeMin: Date;
  timeMax: Date;
}): Promise<GoogleEvent[]> {
  const key = JSON.parse(args.keyJson) as ServiceAccountKey;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const token = await getAccessToken(key, signal);

  const params = new URLSearchParams({
    timeMin: args.timeMin.toISOString(),
    timeMax: args.timeMax.toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "250",
  });
  // Google may split even a small result across pages — a page can come back
  // short or empty with more to follow — so read until there's no next page.
  const events: GoogleEvent[] = [];
  let pageToken: string | undefined;
  do {
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(args.calendarId)}/events?${params}`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal },
    );
    if (!res.ok) {
      throw new Error(`Google Calendar events.list failed: ${res.status} ${await res.text()}`);
    }
    const page = (await res.json()) as {
      items?: GoogleEvent[];
      nextPageToken?: string;
    };
    events.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return events;
}
