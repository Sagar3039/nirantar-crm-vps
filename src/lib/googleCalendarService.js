import { GoogleAuthProvider, signInWithPopup } from "firebase/auth";
import { auth, db } from "@/lib/firebase";
import { doc, updateDoc, getDoc } from "firebase/firestore";
import { toast } from "sonner";

const GCAL_TOKEN_KEY = "nirantar_gcal_access_token";
const GCAL_EMAIL_KEY = "nirantar_gcal_connected_email";
const GCAL_EXPIRY_KEY = "nirantar_gcal_token_expiry";

/**
 * Initiates real Google OAuth popup with Calendar scopes.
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

    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken;
    const email = result.user?.email || "";

    if (!accessToken) {
      throw new Error("Could not retrieve Google OAuth access token. Please verify permissions.");
    }

    // Save token in localStorage
    localStorage.setItem(GCAL_TOKEN_KEY, accessToken);
    localStorage.setItem(GCAL_EMAIL_KEY, email);
    localStorage.setItem(GCAL_EXPIRY_KEY, String(Date.now() + 3500 * 1000));

    // Save connection status in Firestore
    if (subAccountId) {
      try {
        await updateDoc(doc(db, "SubAccount", subAccountId), {
          google_calendar_connected: true,
          google_calendar_email: email,
          google_calendar_connected_at: new Date().toISOString()
        });
      } catch (err) {
        console.warn("Could not update subaccount calendar status in Firestore:", err);
      }
    }

    toast.success(`Connected Google Calendar (${email})`);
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
  localStorage.removeItem(GCAL_TOKEN_KEY);
  localStorage.removeItem(GCAL_EMAIL_KEY);
  localStorage.removeItem(GCAL_EXPIRY_KEY);

  if (subAccountId) {
    try {
      await updateDoc(doc(db, "SubAccount", subAccountId), {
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
 * Returns current access token from localStorage if valid.
 */
export function getStoredGoogleCalendarToken() {
  const token = localStorage.getItem(GCAL_TOKEN_KEY);
  const email = localStorage.getItem(GCAL_EMAIL_KEY);
  const expiry = localStorage.getItem(GCAL_EXPIRY_KEY);

  if (!token) return null;
  return { token, email, isExpired: expiry ? Date.now() > Number(expiry) : false };
}

/**
 * Fetches events from primary and secondary calendars across a generous date window.
 */
export async function fetchGoogleCalendarEvents(accessToken) {
  if (!accessToken) return [];

  // Look back 90 days and forward 365 days
  const timeMin = new Date(Date.now() - 90 * 86400000).toISOString();
  const timeMax = new Date(Date.now() + 365 * 86400000).toISOString();

  let allItems = [];

  // 1. Primary Calendar
  const primaryUrl = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(
    timeMin
  )}&timeMax=${encodeURIComponent(timeMax)}&maxResults=250&singleEvents=true&orderBy=startTime`;

  const res = await fetch(primaryUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    }
  });

  if (res.ok) {
    const data = await res.json();
    allItems = (data.items || []).filter((i) => i.status !== "cancelled");
  } else if (res.status === 401) {
    localStorage.removeItem(GCAL_TOKEN_KEY);
    throw new Error("Google Calendar session expired. Please reconnect.");
  } else {
    const errData = await res.json().catch(() => ({}));
    console.warn("Google Calendar primary events fetch failed:", errData);
  }

  // 2. Secondary calendars in user's calendar list (e.g. Work, personal, team)
  try {
    const listRes = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      }
    });

    if (listRes.ok) {
      const listData = await listRes.json();
      const otherCalendars = (listData.items || []).filter(
        (c) =>
          c.id !== "primary" &&
          c.selected !== false &&
          !c.id.includes("#holiday@group.v.calendar.google.com")
      );

      for (const cal of otherCalendars.slice(0, 5)) {
        try {
          const calUrl = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
            cal.id
          )}/events?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(
            timeMax
          )}&maxResults=100&singleEvents=true&orderBy=startTime`;

          const cRes = await fetch(calUrl, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              Accept: "application/json"
            }
          });

          if (cRes.ok) {
            const cData = await cRes.json();
            const valid = (cData.items || []).filter((i) => i.status !== "cancelled");
            allItems.push(...valid);
          }
        } catch (e) {
          // ignore individual calendar errors
        }
      }
    }
  } catch (err) {
    console.warn("Could not query calendarList:", err);
  }

  // Deduplicate events by id
  const seen = new Set();
  const deduped = [];
  for (const item of allItems) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      deduped.push(item);
    }
  }

  return deduped;
}

/**
 * Creates an event in the user's primary Google Calendar.
 */
export async function createGoogleCalendarEvent(accessToken, eventData) {
  if (!accessToken) {
    throw new Error("Google Calendar is not connected");
  }

  const { title, description, start_time, end_time, location, attendees = [] } = eventData;

  const body = {
    summary: title,
    description: description || "Scheduled via Nirantar CRM",
    location: location || "",
    start: {
      dateTime: new Date(start_time).toISOString()
    },
    end: {
      dateTime: end_time
        ? new Date(end_time).toISOString()
        : new Date(new Date(start_time).getTime() + 30 * 60000).toISOString()
    },
    attendees: attendees.map((email) => ({ email }))
  };

  const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error?.message || `Failed to create Google Calendar event (${res.status})`);
  }

  return await res.json();
}
