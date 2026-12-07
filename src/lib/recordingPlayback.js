/**
 * Pure helpers for the recording player, the in-call recording control and the places that show a recording
 * next to a call (conversations, contact timeline, dialer tabs). No Firebase imports, so the node tests load it.
 */
import { lt } from "./libText.js";

/** A recording still "in progress" / "processing" after this long never finished: show it as failed. */
export const RECORDING_STALE_MS = 24 * 60 * 60 * 1000;

const FAILED_STATUSES = new Set(["absent", "failed", "deleted"]);
const RECORDING_STATUSES = new Set(["in-progress", "paused", "recording"]);
const PROCESSING_STATUSES = new Set(["processing", "stopped", "queued"]);

/**
 * What the player should show for a recording:
 *   "ready"      - completed (or an Activity-derived entry with no status) - play it
 *   "recording"  - the call is still being recorded
 *   "processing" - recording ended, Twilio is still producing the file
 *   "failed"     - absent / failed, or stuck in a non-final (or unknown) status for more than 24h
 */
export function classifyRecordingStatus(recording, now = Date.now()) {
  const raw = recording?.status;
  if (raw === undefined || raw === null || raw === "") return "ready";
  const status = String(raw).trim().toLowerCase();
  if (status === "completed") return "ready";
  if (FAILED_STATUSES.has(status)) return "failed";
  const created = Date.parse(recording?.created_date || "");
  const age = Number.isFinite(created) ? now - created : null;
  if (age !== null && age > RECORDING_STALE_MS) return "failed";
  if (RECORDING_STATUSES.has(status)) return "recording";
  if (PROCESSING_STATUSES.has(status)) return "processing";
  // Unknown status: give it the benefit of the doubt only while it is recent.
  return age === null ? "failed" : "processing";
}

const UNIT_TEXT = {
  hour: { one: "{{count}} hour", other: "{{count}} hours" },
  minute: { one: "{{count}} minute", other: "{{count}} minutes" },
  second: { one: "{{count}} second", other: "{{count}} seconds" },
};
const unit = (n, word) => lt(`recordingPlayback.duration.${word}`, { count: n }, UNIT_TEXT[word]);

/** 65 -> "1 minute 5 seconds", 180 -> "3 minutes", 0 -> "0 seconds". */
export function formatSpokenDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const parts = [];
  if (h) parts.push(unit(h, "hour"));
  if (m) parts.push(unit(m, "minute"));
  if (s || parts.length === 0) parts.push(unit(s, "second"));
  return parts.join(" ");
}

/** aria-valuetext for the seek slider: "1 minute 5 seconds of 3 minutes". */
export function seekValueText(current, total) {
  const now = formatSpokenDuration(current);
  const length = Math.floor(Number(total) || 0);
  return length > 0 ? lt("recordingPlayback.seek_of", { now, length: formatSpokenDuration(length) }, "{{now}} of {{length}}") : now;
}

/** Playback speeds the keyboard steps through (Shift+< slower, Shift+> faster). */
export const SPEED_STEPS = [0.75, 1, 1.25, 1.5, 2];

export function stepSpeed(speed, direction) {
  const idx = SPEED_STEPS.indexOf(speed);
  const from = idx === -1 ? SPEED_STEPS.indexOf(1) : idx;
  const next = Math.min(SPEED_STEPS.length - 1, Math.max(0, from + (direction > 0 ? 1 : -1)));
  return SPEED_STEPS[next];
}

/**
 * Keyboard shortcuts while the player has focus. Returns null for keys the player leaves alone.
 *   Space / K  -> { type: "toggle" }      (Space is left to buttons, which activate themselves)
 *   ← / J      -> { type: "seek", delta: -10 }
 *   → / L      -> { type: "seek", delta: 10 }
 *   Shift+<    -> { type: "speed", direction: -1 }
 *   Shift+>    -> { type: "speed", direction: 1 }
 */
export function playerKeyAction({ key, shiftKey = false, ctrlKey = false, metaKey = false, altKey = false, targetTag = "" } = {}) {
  if (ctrlKey || metaKey || altKey) return null;
  const tag = String(targetTag || "").toUpperCase();
  if (key === " " || key === "Spacebar") return tag === "BUTTON" ? null : { type: "toggle" };
  if (key === "<" || (shiftKey && key === ",")) return { type: "speed", direction: -1 };
  if (key === ">" || (shiftKey && key === ".")) return { type: "speed", direction: 1 };
  if (shiftKey) return null;
  const lower = typeof key === "string" ? key.toLowerCase() : "";
  if (lower === "k") return { type: "toggle" };
  if (key === "ArrowLeft" || lower === "j") return { type: "seek", delta: -10 };
  if (key === "ArrowRight" || lower === "l") return { type: "seek", delta: 10 };
  return null;
}

// ---- Recording SIDs and the Twilio URLs that must never be shown or played directly ----

const SID_EXACT = /^RE[0-9a-fA-F]{32}$/;
const SID_IN_TEXT = /\bRE[0-9a-fA-F]{32}\b/;

export const isRecordingSid = (value) => typeof value === "string" && SID_EXACT.test(value.trim());

/** First recording SID found in a piece of text (e.g. an old voicemail Activity description), else null. */
export function extractRecordingSid(text) {
  if (typeof text !== "string") return null;
  return text.match(SID_IN_TEXT)?.[0] || null;
}

/**
 * The recording SID for an Activity (call / voicemail): its SID fields, else one embedded in the description.
 * Never a URL - audio is only ever fetched through the authenticated proxy by SID.
 */
export function activityRecordingSid(activity) {
  if (!activity) return null;
  for (const field of [activity.recording_sid, activity.last_recording_sid, activity.voicemail_recording_sid]) {
    if (typeof field === "string" && field.trim()) return field.trim();
  }
  return extractRecordingSid(activity.description);
}

// Any link to a Twilio host, or any link to an audio file.
const RECORDING_URL = /https?:\/\/(?:[^\s)"'<>]*twilio\.com[^\s)"'<>]*|[^\s)"'<>]+\.(?:mp3|wav)(?:\?[^\s)"'<>]*)?)/gi;

/** Replaces recording / Twilio links in text with "Recording" so the raw URL is never rendered. */
export function stripRecordingUrls(text) {
  if (typeof text !== "string" || !text) return text;
  const word = lt("recordingPlayback.link", {}, "Recording");
  return text.replace(RECORDING_URL, () => word);
}

/** Appends a page of items to a list, skipping ids already present (Load more may overlap a live update). */
export function mergeUniqueById(existing = [], incoming = []) {
  const seen = new Set(existing.map((item) => item?.id));
  const out = [...existing];
  for (const item of incoming) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

// ---- In-call recording control ----

/** Whole seconds since a recording started (ISO string / ms / Date), or 0 when unknown or in the future. */
export function elapsedSince(startedAt, now = Date.now()) {
  if (startedAt === undefined || startedAt === null || startedAt === "") return 0;
  const start = startedAt instanceof Date ? startedAt.getTime() : typeof startedAt === "number" ? startedAt : Date.parse(startedAt);
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}

/** The start time a getRecordingState / startRecording response carries, under whichever name the server used. */
export const recordingStartFrom = (res) => res?.startedAt || res?.started_at || res?.startTime || res?.start_time || null;

/** Text for a failed recording action: the server's own message (consent, admin-only stop...) when it gave one. */
export function recordingErrorMessage(err, fallback) {
  const msg = typeof err?.message === "string" ? err.message.replace(/^[A-Z_]+:\s*/, "").trim() : "";
  if (!msg || /^(internal|unknown)$/i.test(msg)) return fallback ?? lt("recordingPlayback.action_failed", {}, "Recording action failed. Please try again.");
  return msg;
}
