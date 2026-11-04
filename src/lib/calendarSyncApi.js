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

/** Navigates to Google's consent screen in a popup window; Google returns via the backend to `returnUrl`. */
export async function connectOAuthCalendar(accountId, provider, returnUrl = window.location.href.split("?")[0]) {
  const data = await call("startCalendarOAuth", { accountId, provider, returnUrl });
  if (!data?.url) throw new Error("Could not start the connection. Please try again.");

  const width = 600;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2.5));

  const popup = window.open(
    data.url,
    "calendar_oauth_popup",
    `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no,resizable=yes,scrollbars=yes`
  );

  if (!popup || popup.closed || typeof popup.closed === "undefined") {
    // Popup was blocked by browser popup blocker, fallback to window navigation
    window.location.assign(data.url);
    return;
  }

  return new Promise((resolve, reject) => {
    let resolved = false;

    const handler = (event) => {
      if (event.data?.type === "CALENDAR_OAUTH_SUCCESS") {
        resolved = true;
        window.removeEventListener("message", handler);
        clearInterval(timer);
        resolve(event.data);
      } else if (event.data?.type === "CALENDAR_OAUTH_ERROR") {
        resolved = true;
        window.removeEventListener("message", handler);
        clearInterval(timer);
        reject(new Error(event.data.error || "Calendar connection failed"));
      }
    };

    window.addEventListener("message", handler);

    const timer = setInterval(() => {
      if (popup.closed) {
        clearInterval(timer);
        window.removeEventListener("message", handler);
        if (!resolved) {
          // If popup closed without a postMessage, resolve to trigger connection reload
          resolve({ popupClosed: true });
        }
      }
    }, 800);
  });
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
