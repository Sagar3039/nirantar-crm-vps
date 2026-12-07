import { GoogleAuthProvider, signInWithPopup, linkWithPopup, reauthenticateWithPopup } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { writeSubAccount } from "@/lib/tenancyWrites";
import { toast } from "sonner";

import { lt } from "./libText.js";
const GCAL_TOKEN_KEY = "nirantar_gcal_access_token";
const GCAL_EMAIL_KEY = "nirantar_gcal_connected_email";
const GCAL_EXPIRY_KEY = "nirantar_gcal_token_expiry";

/**
 * Initiates Google OAuth with Calendar scopes without hijacking the current session.
 */
export async function connectGoogleCalendar(subAccountId) {
  try {
    const provider = new GoogleAuthProvider();
    provider.addScope("https://www.googleapis.com/auth/calendar.events");
    provider.addScope("https://www.googleapis.com/auth/calendar.readonly");
    provider.setCustomParameters({
      prompt: "consent",
      access_type: "offline"
    });

    let result;
    const currentUser = auth.currentUser;

    if (currentUser) {
      try {
        result = await linkWithPopup(currentUser, provider);
      } catch (linkErr) {
        if (
          linkErr.code === "auth/provider-already-linked" ||
          linkErr.code === "auth/credential-already-in-use"
        ) {
          result = await reauthenticateWithPopup(currentUser, provider);
        } else {
          result = await signInWithPopup(auth, provider);
        }
      }
    } else {
      result = await signInWithPopup(auth, provider);
    }

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;
    const email = result.user?.email || currentUser?.email || "";

    if (!accessToken) {
      throw new Error("Could not retrieve Google OAuth access token. Please verify permissions.");
    }

    sessionStorage.setItem(GCAL_TOKEN_KEY, accessToken);
    sessionStorage.setItem(GCAL_EMAIL_KEY, email);
    sessionStorage.setItem(GCAL_EXPIRY_KEY, String(Date.now() + 3500 * 1000));

    if (subAccountId) {
      try {
        await writeSubAccount(subAccountId, {
          google_calendar_connected: true,
          google_calendar_email: email,
          google_calendar_connected_at: new Date().toISOString()
        });
      } catch (err) {
        console.warn("Could not update subaccount calendar status in Firestore:", err);
      }
    }

    toast.success(lt("googleCalendar.connected", { email }, "Connected Google Calendar ({{email}})"));
    return { accessToken, email };
  } catch (err) {
    console.error("Google Calendar connection error:", err);
    if (err.code === "auth/popup-closed-by-user") {
      throw new Error("Connection cancelled: login popup was closed.");
    }
    if (err.code === "auth/cancelled-popup-request") {
      throw new Error("Another authentication popup is already open.");
    }
    throw new Error(err.message || "Failed to connect to Google Calendar");
  }
}

/**
 * Disconnect Google Calendar and clear saved credentials.
 */
export async function disconnectGoogleCalendar(subAccountId) {
  sessionStorage.removeItem(GCAL_TOKEN_KEY);
  sessionStorage.removeItem(GCAL_EMAIL_KEY);
  sessionStorage.removeItem(GCAL_EXPIRY_KEY);
  localStorage.removeItem(GCAL_TOKEN_KEY);
  localStorage.removeItem(GCAL_EMAIL_KEY);
  localStorage.removeItem(GCAL_EXPIRY_KEY);

  if (subAccountId) {
    try {
      await writeSubAccount(subAccountId, {
        google_calendar_connected: false,
        google_calendar_disconnected_at: new Date().toISOString()
      });
    } catch (err) {
      console.warn("Could not update subaccount disconnect in Firestore:", err);
    }
  }

  return true;
}

/**
 * Returns current access token from storage if valid.
 */
export function getStoredGoogleCalendarToken() {
  localStorage.removeItem(GCAL_TOKEN_KEY);
  localStorage.removeItem(GCAL_EMAIL_KEY);
  localStorage.removeItem(GCAL_EXPIRY_KEY);
  const token = sessionStorage.getItem(GCAL_TOKEN_KEY);
  const email = sessionStorage.getItem(GCAL_EMAIL_KEY);
  const expiry = sessionStorage.getItem(GCAL_EXPIRY_KEY);

  if (!token) return null;
  return { token, email, isExpired: expiry ? Date.now() > Number(expiry) : false };
}

/**
 * Fetches events from primary Google Calendar.
 */
export async function fetchGoogleCalendarEvents(accessToken) {
  if (!accessToken) return [];

  const timeMin = new Date(Date.now() - 90 * 86400000).toISOString();
  const timeMax = new Date(Date.now() + 365 * 86400000).toISOString();

  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
    timeMin
  )}&timeMax=${encodeURIComponent(timeMax)}&singleEvents=true&orderBy=startTime`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!res.ok) {
    if (res.status === 401) {
      sessionStorage.removeItem(GCAL_TOKEN_KEY);
      localStorage.removeItem(GCAL_TOKEN_KEY);
      throw new Error("Google Calendar token expired. Please reconnect.");
    }
    throw new Error(`Google Calendar API error: ${res.statusText}`);
  }

  const data = await res.json();
  return (data.items || []).map((e) => ({
    id: e.id,
    title: e.summary || lt("googleCalendar.untitled", {}, "Untitled Event"),
    description: e.description || "",
    location: e.location || "",
    start_time: e.start?.dateTime || e.start?.date,
    end_time: e.end?.dateTime || e.end?.date,
    htmlLink: e.htmlLink,
    source: "google_calendar"
  }));
}

/**
 * Creates an event in Google Calendar.
 */
export async function createGoogleCalendarEvent(accessToken, eventData) {
  if (!accessToken) throw new Error("No Google Calendar access token provided.");

  const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      summary: eventData.title || eventData.name,
      description: eventData.notes || eventData.description,
      location: eventData.location,
      start: { dateTime: new Date(eventData.start_time).toISOString() },
      end: { dateTime: new Date(eventData.end_time || Date.now() + 3600000).toISOString() }
    })
  });

  if (!res.ok) {
    throw new Error(`Google Calendar event creation failed: ${res.statusText}`);
  }

  return res.json();
}
