import { functions } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";

/**
 * Calendar sync client. All OAuth / API-key handling happens in Cloud
 * Functions (functions/src/calendarSync.js); the browser only receives the
 * Google consent URL and non-secret metadata. Tokens never reach the frontend.
 */
export const CALENDAR_PROVIDERS = {
  google: { id: "google", label: "Google Calendar", twoWay: true, auth: "oauth" },
  outlook: { id: "outlook", label: "Outlook / Microsoft 365", twoWay: true, auth: "oauth" },
  calcom: {
    id: "calcom",
    label: "Cal.com",
    twoWay: false,
    auth: "key",
    keyLabel: "Cal.com API key",
    keyHelp: "Cal.com → Settings → Developer → API keys",
  },
  calendly: {
    id: "calendly",
    label: "Calendly",
    twoWay: false,
    auth: "key",
    keyLabel: "Calendly personal access token",
    keyHelp: "Calendly → Integrations → API & Webhooks → Personal access tokens",
  },
};

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

export const listCalendarConnections = (accountId) => call("listCalendarConnections", { accountId });

/** Navigates to Google's consent screen; Google returns via the backend to `returnUrl`. */
export async function connectOAuthCalendar(accountId, provider, returnUrl = window.location.href.split("?")[0]) {
  const data = await call("startCalendarOAuth", { accountId, provider, returnUrl });
  if (!data?.url) throw new Error("Could not start the connection. Please try again.");
  window.location.assign(data.url);
}

export const connectCalendarApiKey = (accountId, provider, apiKey) =>
  call("connectCalendarApiKey", { accountId, provider, apiKey });

export const syncCalendarNow = (accountId, provider) => call("syncCalendarNow", { accountId, provider });
export const listProviderCalendars = (accountId, provider) => call("listProviderCalendars", { accountId, provider });
/** settings: { sync_mode, write_calendar_id, read_calendar_ids, all_day_blocks, push_enabled } */
export const updateCalendarSettings = (accountId, provider, settings) => call("updateCalendarSettings", { accountId, provider, ...settings });

// Booking calendars (availability engine)
export const getBookingAvailability = (accountId, calendarId, from, to) => call("getBookingAvailability", { accountId, calendarId, from, to });
export const createBooking = (accountId, calendarId, start, contact, notes) => call("createBooking", { accountId, calendarId, start, contact, notes });

export const SYNC_MODES = [
  { id: "two_way", label: "Two-way", hint: "Events show in colour, invitees become contacts, workflows run." },
  { id: "one_way", label: "One-way", hint: "CRM appointments go to the calendar. Calendar events show grey; no contacts or workflows." },
  { id: "disabled_triggers", label: "Two-way, no triggers", hint: "Like two-way, but synced events never start workflows." },
];
export const disconnectCalendar = (accountId, provider) => call("disconnectCalendar", { accountId, provider });
