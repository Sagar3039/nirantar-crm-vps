/**
 * Pure helpers for logging a dialer call after it ends (no Firebase imports, so the node tests load it).
 */

/**
 * Phone strings a Contact.phone may be stored as, for a bounded `where("phone", "in", ...)` lookup instead of
 * reading every contact. Mirrors getPhoneSearchCandidates in functions/src/lib/guard.js. At most 30 values
 * (Firestore's `in` limit).
 */
export function phoneLookupCandidates(rawPhone, defaultCountry = "91") {
  if (!rawPhone || typeof rawPhone !== "string") return [];
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7) return [];

  const out = new Set([trimmed]);
  const cc = String(defaultCountry || "").replace(/\D/g, "") || "91";
  const e164 = trimmed.startsWith("+") ? `+${digits}` : `+${cc}${digits.replace(/^0+/, "")}`;
  out.add(e164);
  const e164Digits = e164.slice(1);
  for (const len of [1, 2, 3]) {
    if (e164Digits.length > len) {
      out.add(`+${e164Digits.slice(0, len)} ${e164Digits.slice(len)}`);
      out.add(`+${e164Digits.slice(0, len)}-${e164Digits.slice(len)}`);
    }
  }
  out.add(digits);
  if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    out.add(last10);
    out.add(`+91${last10}`);
    out.add(`+91 ${last10}`);
    out.add(`+1${last10}`);
    out.add(`+1 ${last10}`);
    out.add(`0${last10}`);
  }
  return [...out].filter(Boolean).slice(0, 30);
}

/**
 * Fields the after-call screen adds to the call's existing Activity (written by the voice webhooks): only what
 * the agent entered, plus has_recording when a recording ran. Status, duration, created_date and the
 * description stay as the server wrote them.
 */
export function afterCallPatch({ disposition, notes, hadRecording, now = new Date() } = {}) {
  const patch = {
    disposition: disposition || "Completed",
    notes: notes || "",
    updated_date: (now instanceof Date ? now : new Date(now)).toISOString(),
  };
  if (hadRecording) patch.has_recording = true;
  return patch;
}

/** A full Activity for a call the server has no record of (no CallSid, or its Activity is missing). */
export function newCallActivity({ dialed, fromNumber, callSid, contact, ownerEmail, accountId, durationSeconds, formattedDuration, disposition, notes, hadRecording, now = new Date() }) {
  const disp = disposition || "Completed";
  return {
    type: "call",
    direction: "outbound",
    // i18n-ignore: saved on the Activity (data the server and every viewer read), not shown as interface text
    title: `Outbound Call to ${dialed}`,
    description: `Duration: ${formattedDuration}. Disposition: ${disp}.${notes ? ` Notes: ${notes}` : ""}`, // i18n-ignore: saved on the Activity too
    contact_id: contact?.id || null,
    contact_name: contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || dialed : dialed,
    sub_account_id: accountId,
    owner_email: ownerEmail || "",
    status: "completed",
    duration_seconds: durationSeconds,
    notes: notes || "",
    disposition: disp,
    from_number: fromNumber || "",
    to_number: dialed,
    call_sid: callSid || "",
    provider_sid: callSid || "",
    has_recording: Boolean(hadRecording),
    created_date: (now instanceof Date ? now : new Date(now)).toISOString(),
  };
}
