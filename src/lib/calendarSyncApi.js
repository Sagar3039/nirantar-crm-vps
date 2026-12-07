import * as vps from "@/lib/calendarsApi";

import { lt } from "./libText.js";
/**
 * Calendar sync client. All OAuth / API-key handling happens on the VPS (server/src/calendars/sync.js); the browser
 * only receives the
 *
 * Google consent URL and non-secret metadata. Tokens never reach the frontend.
 */
export const CALENDAR_PROVIDERS = {
  google: { id: "google", get label() { return lt("calendarSync.calendar_providers.google", {}, "Google Calendar"); }, twoWay: true, auth: "oauth" },
  outlook: { id: "outlook", get label() { return lt("calendarSync.calendar_providers.outlook", {}, "Outlook / Microsoft 365"); }, twoWay: true, auth: "oauth" },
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


export const listCalendarConnections = (accountId, userId) => (vps.pgListConnections(accountId, userId));

/** Navigates to Google/Microsoft consent screen in a popup window; Google/Microsoft returns via the backend. */
export async function connectOAuthCalendar(accountId, provider, returnUrl = window.location.href.split("?")[0]) {
  const width = 600;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2.5));

  // Open synchronously so the browser popup blocker never blocks the user gesture
  const popup = window.open(
    "about:blank",
    "calendar_oauth_popup",
    `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no,resizable=yes,scrollbars=yes`
  );

  let data;
  try {
    data = await vps.pgStartOAuth(accountId, provider, returnUrl);
    if (!data?.url) throw new Error("Could not start the connection. Please try again.");
    if (popup && !popup.closed) {
      popup.location.href = data.url;
    } else {
      window.location.assign(data.url);
      return;
    }
  } catch (err) {
    if (popup && !popup.closed) popup.close();
    throw err;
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
      if (!popup || popup.closed) {
        clearInterval(timer);
        window.removeEventListener("message", handler);
        if (!resolved) {
          resolve({ popupClosed: true });
        }
      }
    }, 800);
  });
}

export const connectCalendarApiKey = (accountId, provider, apiKey) =>
  (vps.pgConnectApiKey(accountId, provider, apiKey));

export const syncCalendarNow = (accountId, provider) => (vps.pgSyncNow(accountId, provider));
export const listProviderCalendars = (accountId, provider) => (vps.pgProviderCalendars(accountId, provider));
/** settings: { sync_mode, write_calendar_id, read_calendar_ids, all_day_blocks, push_enabled } */
export const updateCalendarSettings = (accountId, provider, settings) => (vps.pgUpdateConnection(accountId, provider, settings));

// Booking calendars (availability engine)
export const getBookingAvailability = (accountId, calendarId, from, to) => (vps.pgBookingAvailability(accountId, calendarId, from, to));
export const createBooking = (accountId, calendarId, start, contact, notes) => (vps.pgCreateBooking(accountId, calendarId, start, contact, notes));

// Public booking endpoints (no login required for clients & leads)
export const getPublicBookingCalendar = (accountId, slugOrId) =>
  (vps.pubCalendar(accountId, slugOrId));

export const getPublicBookingAvailability = (accountId, slugOrId, from, to, timezone) =>
  (vps.pubSlots(accountId, slugOrId, from, to));

export const createPublicBooking = (accountId, slugOrId, { start, contact, notes }) =>
  (vps.pubBook(accountId, slugOrId, { start, contact, notes }));

export const SYNC_MODES = [
  { id: "two_way", get label() { return lt("calendarSync.sync_modes.two_way", {}, "Two-way"); }, get hint() { return lt("calendarSync.sync_modes.two_way_hint", {}, "Events show in colour, invitees become contacts, workflows run."); } },
  { id: "one_way", get label() { return lt("calendarSync.sync_modes.one_way", {}, "One-way"); }, get hint() { return lt("calendarSync.sync_modes.one_way_hint", {}, "CRM appointments go to the calendar. Calendar events show grey; no contacts or workflows."); } },
  { id: "disabled_triggers", get label() { return lt("calendarSync.sync_modes.disabled_triggers", {}, "Two-way, no triggers"); }, get hint() { return lt("calendarSync.sync_modes.disabled_triggers_hint", {}, "Like two-way, but synced events never start workflows."); } },
];
export const disconnectCalendar = (accountId, provider) => (vps.pgDisconnect(accountId, provider));
