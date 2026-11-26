/**
 * Calendar synchronization (Google Calendar, Cal.com, Calendly).
 *
 * The CRM's own calendar is the `Appointment` collection and stays the single
 * source of truth for the UI. External calendars are SYNCED INTO it:
 *
 *   Google Calendar  two-way. Events are pulled incrementally (syncToken) into
 *                    Appointment docs; appointments created / edited / deleted in
 *                    the CRM are pushed back to the connected user's Google
 *                    calendar by the `appointmentCalendarPush` trigger.
 *   Cal.com          one-way import of bookings (API key).
 *   Calendly         one-way import of scheduled events + invitee (personal
 *                    access token).
 *
 * Security model (same as the mailbox sync):
 *   - Google uses the server-side authorization-code + PKCE flow. Refresh and
 *     access tokens are AES-256-GCM encrypted (lib/tokenCrypto.js) in
 *     CalendarConnections, which Firestore rules deny to every client.
 *   - Cal.com / Calendly API keys are encrypted the same way and are never
 *     returned to the browser (callables return non-secret metadata only).
 *   - Every callable checks the caller's permission on the `calendars` module
 *     for the sub-account being acted on.
 *
 * Loop prevention: every Appointment carries `sync_hash`, a hash of the fields
 * that are mirrored to Google. A write whose hash equals the stored hash (i.e.
 * the sync engine itself wrote it, or nothing relevant changed) is never
 * pushed again.
 *
 * Conflict policy: if an appointment has local edits that were not pushed yet
 * (its content hash differs from `sync_hash`), the local edit wins; otherwise
 * the provider's version wins.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const crypto = require("crypto");
const { db } = require("./lib/admin");
const { requirePermission } = require("./lib/guard");
const { oauthRedirectUri } = require("./lib/functionUrl");
const { encryptToken, decryptToken, randomUrlSafe, pkceChallenge } = require("./lib/tokenCrypto");
const mailbox = require("./mailbox");
const { PROVIDERS, ProviderError } = require("./calendar/providers");

const { MAILBOX_SECRETS, validateReturnUrl, encKey, postForm, providerErrorMessage, getJson, revokeGoogleToken } = mailbox;

const CONNECTIONS = "CalendarConnections";
const STATES = "OAuthStates"; // shared with the mailbox flow; `kind: "calendar"` tells them apart
const STATE_TTL_MS = 10 * 60 * 1000;
const LOCK_MS = 5 * 60 * 1000;
const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly", // lets users pick which calendars to sync
];
const OUTLOOK_SCOPES = ["openid", "email", "profile", "offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Calendars.ReadWrite"];
const API_KEY_PROVIDERS = new Set(["calcom", "calendly"]);
const OAUTH_PROVIDERS = new Set(["google", "outlook"]); // two-way providers
const ALL_PROVIDERS = new Set(["google", "outlook", "calcom", "calendly"]);
// GHL-style sync modes. one_way: CRM -> calendar only; external events shown muted, no contacts, no workflows.
// two_way: events shown in colour, invitees become contacts, workflows run. disabled_triggers: two_way without workflows.
const SYNC_MODES = new Set(["one_way", "two_way", "disabled_triggers"]);
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com"]);

const DAY = 86400000;
const PULL_BACK_DAYS = 60;
const PULL_FORWARD_DAYS = 365;

// ------------------------------------------------------------ helpers ------

function requireProvider(value) {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!ALL_PROVIDERS.has(id)) {
    throw new HttpsError("invalid-argument", 'provider must be "google", "outlook", "calcom" or "calendly".');
  }
  return id;
}

function connectionId(uid, accountId, provider) {
  return `${uid}_${accountId}_${provider}`;
}

function canonTime(v) {
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : String(v || "");
}

/** Hash of the fields mirrored to Google. Used to detect "changed since last sync". */
function contentHash(a) {
  const payload = JSON.stringify([
    String(a.title || ""),
    String(a.description || ""),
    String(a.location || ""),
    canonTime(a.start_time),
    canonTime(a.end_time),
    String(a.status || "scheduled") === "cancelled" ? "cancelled" : "active",
  ]);
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 32);
}

function googleCfg() {
  return mailbox.PROVIDERS.google;
}

/** OAuth client config for a two-way provider (shares the Gmail / Outlook mailbox app registrations). */
function oauthCfg(provider) {
  return provider === "outlook" ? mailbox.PROVIDERS.microsoft : mailbox.PROVIDERS.google;
}

/** Calendars a connection reads from: the write calendar plus any extra "conflict" calendars. */
function readCalendarIds(conn) {
  const write = conn.write_calendar_id || "primary";
  return Array.from(new Set([write, ...(Array.isArray(conn.read_calendar_ids) ? conn.read_calendar_ids : [])]));
}

function publicView(conn) {
  return {
    provider: conn.provider,
    label: PROVIDERS[conn.provider]?.label || conn.provider,
    two_way: PROVIDERS[conn.provider]?.twoWay === true,
    email: conn.email || "",
    display_name: conn.display_name || "",
    status: conn.status || "connected",
    last_error: conn.status === "needs_reauth" || conn.status === "error" ? conn.last_error || null : null,
    connected_at: conn.connected_at || null,
    last_synced_at: conn.last_synced_at || null,
    last_sync_summary: conn.last_sync_summary || null,
    push_enabled: conn.push_enabled !== false,
    sync_mode: SYNC_MODES.has(conn.sync_mode) ? conn.sync_mode : "two_way",
    write_calendar_id: conn.write_calendar_id || null,
    read_calendar_ids: Array.isArray(conn.read_calendar_ids) ? conn.read_calendar_ids : [],
    all_day_blocks: conn.all_day_blocks !== false,
    can_list_calendars: conn.can_list_calendars !== false,
  };
}

async function loadConnection(id) {
  const snap = await db.collection(CONNECTIONS).doc(id).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

/** Bell and email to the person whose calendar it is, once (lib/connectionLost.js). */
const tellReconnect = (conn) => require("./lib/connectionLost").connectionLost(conn, { kind: "calendar", label: PROVIDERS[conn.provider]?.label || "Calendar" });

async function markStatus(conn, status, message) {
  if (status === "needs_reauth") await tellReconnect(conn);
  await db
    .collection(CONNECTIONS)
    .doc(conn.id)
    .set({ status, last_error: message || null, updated_at: new Date().toISOString() }, { merge: true });
}

// ----------------------------------------------------- Google tokens ------

async function getAccessToken(conn, { fetchPost = postForm } = {}) {
  const key = encKey();
  if (conn.access_token_enc && Number(conn.access_token_expires_at || 0) > Date.now() + 60 * 1000) {
    return decryptToken(conn.access_token_enc, key);
  }
  const refreshToken = decryptToken(conn.refresh_token_enc, key);
  if (!refreshToken) {
    await markStatus(conn, "needs_reauth", "No refresh token stored.");
    throw new ProviderError(`${PROVIDERS[conn.provider]?.label || "Calendar"} must be reconnected.`, { code: "auth" });
  }
  const cfg = oauthCfg(conn.provider);
  const { ok, body } = await fetchPost(cfg.tokenUrl(), {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: cfg.clientId(),
    client_secret: cfg.clientSecret(),
    ...(conn.provider === "outlook" ? { scope: OUTLOOK_SCOPES.join(" ") } : {}),
  });
  if (!ok || !body.access_token) {
    const msg = providerErrorMessage(body, "Token refresh failed");
    if (body?.error === "invalid_grant" || body?.error === "unauthorized_client") {
      await markStatus(conn, "needs_reauth", msg);
      throw new ProviderError(`${PROVIDERS[conn.provider]?.label} connection (${conn.email}) expired or was revoked. Reconnect it.`, { code: "auth" });
    }
    throw new ProviderError(`${PROVIDERS[conn.provider]?.label}: could not refresh access token (${msg}).`, { code: "provider" });
  }
  const patch = {
    access_token_enc: encryptToken(body.access_token, key),
    access_token_expires_at: Date.now() + Math.max(60, Number(body.expires_in || 3600) - 60) * 1000,
    status: "connected",
    last_error: null,
    updated_at: new Date().toISOString(),
  };
  if (body.refresh_token) patch.refresh_token_enc = encryptToken(body.refresh_token, key); // Microsoft rotates refresh tokens
  await db.collection(CONNECTIONS).doc(conn.id).set(patch, { merge: true });
  return body.access_token;
}

// ---------------------------------------------------------- pull/apply ----

async function findContactByEmail(accountId, email) {
  if (!email) return null;
  for (const candidate of new Set([email, email.toLowerCase()])) {
    const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).where("email", "==", candidate).limit(1).get();
    if (!snap.empty) return { id: snap.docs[0].id, ...snap.docs[0].data() };
  }
  return null;
}

async function createContactFromGuest(conn, guest) {
  const email = String(guest.email || "").toLowerCase();
  const own = String(conn.email || "").toLowerCase();
  if (!email || email === own) return null;
  const domain = email.split("@")[1] || "";
  const ownDomain = own.split("@")[1] || "";
  if (domain && domain === ownDomain && !FREE_MAIL.has(domain)) return null; // colleague, not a lead
  const [first, ...rest] = String(guest.name || "").trim().split(/\s+/).filter(Boolean);
  const ref = await db.collection("Contact").add({
    first_name: first || email.split("@")[0],
    last_name: rest.join(" "),
    email,
    status: "lead",
    source: `${PROVIDERS[conn.provider]?.label || "Calendar"} invite`,
    sub_account_id: conn.sub_account_id,
    created_date: new Date().toISOString(),
  });
  return { id: ref.id, first_name: first || email.split("@")[0], last_name: rest.join(" "), email };
}

/**
 * Applies one mapped external event to the Appointment collection.
 * ctx.calendarId = the provider calendar the event came from.
 * Returns "created" | "updated" | "cancelled" | "skipped".
 */
async function applyExternalEvent(conn, mapped, rawEvent, ctx = {}) {
  if (!mapped || !mapped.external_id) return "skipped";
  const accountId = conn.sub_account_id;
  const provider = conn.provider;
  const calendarId = ctx.calendarId || conn.write_calendar_id || "primary";
  const mode = SYNC_MODES.has(conn.sync_mode) ? conn.sync_mode : "two_way";
  const now = new Date().toISOString();

  const snap = await db
    .collection("Appointment")
    .where("sub_account_id", "==", accountId)
    .where("external_provider", "==", provider)
    .where("external_id", "==", mapped.external_id)
    .limit(5)
    .get();
  let existing = snap.docs.map((d) => ({ id: d.id, ...d.data() })).find((a) => !a.external_connection_id || a.external_connection_id === conn.id) || null;

  // An event we just pushed whose write-back has not landed yet: link it instead of duplicating.
  if (!existing && provider === "google") {
    const crmId = rawEvent?.extendedProperties?.private?.nirantar_appointment_id;
    if (crmId) {
      const doc = await db.collection("Appointment").doc(String(crmId)).get();
      if (doc.exists && doc.data().sub_account_id === accountId && !doc.data().external_id) existing = { id: doc.id, ...doc.data() };
    }
  }
  if (!existing && provider === "outlook" && mapped.fields?.start_time) {
    // Outlook events carry no CRM marker: match a just-created, not-yet-linked appointment by title + start.
    const recent = await db.collection("Appointment").where("sub_account_id", "==", accountId).where("owner_uid", "==", conn.uid).get();
    existing =
      recent.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .find(
          (a) =>
            !a.external_id &&
            a.title === mapped.fields.title &&
            canonTime(a.start_time) === mapped.fields.start_time &&
            Date.now() - new Date(a.updated_at || a.created_at || 0).getTime() < 10 * 60 * 1000
        ) || null;
  }

  if (existing) {
    if (mapped.cancelled) {
      if (existing.status === "cancelled") return "skipped";
      await db.collection("Appointment").doc(existing.id).set(
        {
          status: "cancelled",
          external_updated: mapped.external_updated || existing.external_updated || null,
          sync_hash: contentHash({ ...existing, status: "cancelled" }),
          last_synced_at: now,
          updated_at: now,
        },
        { merge: true }
      );
      return "cancelled";
    }
    if (existing.external_updated && mapped.external_updated && existing.external_updated === mapped.external_updated && existing.external_calendar_id) return "skipped";
    // Unpushed local edits win; the push trigger will deliver them.
    if (existing.sync_hash && existing.sync_hash !== contentHash(existing)) return "skipped";

    const next = { ...existing, ...mapped.fields };
    const patch = {
      ...mapped.fields,
      external_provider: provider,
      external_id: mapped.external_id,
      external_connection_id: conn.id,
      external_calendar_id: calendarId,
      external_updated: mapped.external_updated || null,
      external_url: mapped.external_url || existing.external_url || null,
      sync_hash: contentHash(next),
      last_synced_at: now,
      updated_at: now,
    };
    // Never overwrite a CRM-side contact link or custom type with an empty/generic value.
    if (existing.contact_id) {
      delete patch.contact_name;
      delete patch.contact_email;
    }
    if (existing.type && existing.type !== "other") delete patch.type;
    await db.collection("Appointment").doc(existing.id).set(patch, { merge: true });
    return "updated";
  }

  if (mapped.cancelled || !mapped.fields.start_time) return "skipped"; // don't import cancelled / undatable events

  // Contacts: two_way and disabled_triggers match the invitee (creating a lead when new); one_way never touches contacts.
  let contact = null;
  if (mode !== "one_way") {
    const guests = mapped.guests || (mapped.fields.contact_email ? [{ email: mapped.fields.contact_email, name: mapped.fields.contact_name }] : []);
    for (const g of guests) {
      contact = (await findContactByEmail(accountId, g.email)) || null;
      if (contact) break;
    }
    if (!contact && guests.length) {
      for (const g of guests) {
        contact = await createContactFromGuest(conn, g);
        if (contact) break;
      }
    }
  }

  const doc = {
    ...mapped.fields,
    sub_account_id: accountId,
    contact_id: contact ? contact.id : null,
    contact_name: contact
      ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || mapped.fields.contact_name || ""
      : mode === "one_way"
      ? ""
      : mapped.fields.contact_name || "",
    assigned_to: conn.email || "",
    owner_uid: conn.uid,
    source: provider,
    sync_display: mode === "one_way" ? "muted" : null, // one-way events render grey, like GHL
    automation_skip: mode !== "two_way", // no workflows for one_way / disabled_triggers
    external_provider: provider,
    external_id: mapped.external_id,
    external_connection_id: conn.id,
    external_calendar_id: calendarId,
    external_updated: mapped.external_updated || null,
    external_url: mapped.external_url || null,
    sync_hash: contentHash(mapped.fields),
    last_synced_at: now,
    created_at: now,
    updated_at: now,
  };
  await db.collection("Appointment").add(doc);
  return "created";
}

async function acquireLock(connId) {
  const ref = db.collection(CONNECTIONS).doc(connId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    if (Number(snap.data().sync_lock_until || 0) > Date.now()) return false;
    tx.set(ref, { sync_lock_until: Date.now() + LOCK_MS }, { merge: true });
    return true;
  });
}

async function releaseLock(connId, patch = {}) {
  await db.collection(CONNECTIONS).doc(connId).set({ sync_lock_until: 0, ...patch }, { merge: true });
}

/** Outlook has no deletion feed: anything inside the pulled window that vanished upstream is cancelled here. */
async function reconcileMissing(conn, calendarId, seenIds, timeMin, timeMax) {
  const snap = await db.collection("Appointment").where("sub_account_id", "==", conn.sub_account_id).where("external_connection_id", "==", conn.id).get();
  let n = 0;
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const d of snap.docs) {
    const a = d.data();
    if ((a.external_calendar_id || "primary") !== calendarId || a.status === "cancelled" || !a.external_id) continue;
    if (seenIds.has(a.external_id)) continue;
    const start = new Date(a.start_time).getTime();
    if (!(start >= new Date(timeMin).getTime() && start <= new Date(timeMax).getTime())) continue;
    if (new Date(a.last_synced_at || 0).getTime() > cutoff) continue; // just pushed/pulled: give the provider time
    if (a.sync_hash && a.sync_hash !== contentHash(a)) continue; // unpushed local edit
    await d.ref.set({ status: "cancelled", sync_hash: contentHash({ ...a, status: "cancelled" }), last_synced_at: new Date().toISOString() }, { merge: true });
    n += 1;
  }
  return n;
}

/** Pulls everything new from one connection into the Appointment collection. */
async function syncConnection(connIn, { fetchImpl = fetch } = {}) {
  const conn = await loadConnection(connIn.id);
  if (!conn || conn.status === "needs_reauth") return { skipped: true };
  if (!(await acquireLock(conn.id))) return { skipped: true, reason: "already_running" };

  const counts = { created: 0, updated: 0, cancelled: 0, skipped: 0 };
  const timeMin = new Date(Date.now() - PULL_BACK_DAYS * DAY).toISOString();
  const timeMax = new Date(Date.now() + PULL_FORWARD_DAYS * DAY).toISOString();
  const patch = {};
  try {
    const key = encKey();
    const batches = []; // { calendarId, rows:[{raw,mapped}], complete, reconcile }
    if (OAUTH_PROVIDERS.has(conn.provider)) {
      const adapter = PROVIDERS[conn.provider];
      const token = await getAccessToken(conn);
      const tokens = { ...(conn.sync_tokens || {}) };
      for (const calendarId of readCalendarIds(conn)) {
        let pulled;
        try {
          pulled = await adapter.pull({ token, calendarId, syncToken: tokens[calendarId] || null, timeMin, timeMax, fetchImpl });
        } catch (err) {
          if (err.code === "gone") pulled = await adapter.pull({ token, calendarId, syncToken: null, timeMin, timeMax, fetchImpl }); // stale token: full resync
          else if (calendarId !== (conn.write_calendar_id || "primary") && (err.status === 404 || err.status === 403)) continue; // extra calendar vanished / lost access
          else throw err;
        }
        if (pulled.nextSyncToken) tokens[calendarId] = pulled.nextSyncToken;
        batches.push({
          calendarId,
          // Google all-day dates are days in the calendar's own zone (pulled.timeZone); Outlook ignores the option.
          rows: pulled.events.map((raw) => ({ raw, mapped: adapter.map(raw, { timeZone: pulled.timeZone }) })),
          reconcile: conn.provider === "outlook" && pulled.complete !== false,
        });
      }
      patch.sync_tokens = tokens;
    } else {
      const apiKey = decryptToken(conn.api_key_enc, key);
      const adapter = PROVIDERS[conn.provider];
      const pulled = await adapter.pull({ apiKey, userUri: conn.user_uri, timeMin, timeMax: new Date(Date.now() + 180 * DAY).toISOString(), fetchImpl });
      batches.push({ calendarId: conn.provider, rows: pulled.events.map((raw) => ({ raw, mapped: adapter.map(raw) })), reconcile: false });
    }

    for (const batch of batches) {
      const seen = new Set();
      for (const { raw, mapped } of batch.rows) {
        if (mapped?.external_id) seen.add(mapped.external_id);
        try {
          const r = await applyExternalEvent(conn, mapped, raw, { calendarId: batch.calendarId });
          counts[r] += 1;
        } catch (err) {
          counts.skipped += 1;
          console.warn(`[calendar] could not apply event for ${conn.id}:`, err.message);
        }
      }
      if (batch.reconcile) counts.cancelled += await reconcileMissing(conn, batch.calendarId, seen, timeMin, timeMax);
    }

    Object.assign(patch, { status: "connected", last_error: null, last_synced_at: new Date().toISOString(), last_sync_summary: counts });
    await releaseLock(conn.id, patch);
    return { ...counts };
  } catch (err) {
    const needsReauth = err instanceof ProviderError && err.code === "auth";
    if (needsReauth) await tellReconnect(conn);
    await releaseLock(conn.id, {
      status: needsReauth ? "needs_reauth" : "error",
      last_error: String(err.message || "Sync failed").slice(0, 300),
      updated_at: new Date().toISOString(),
    });
    throw err;
  }
}

// ------------------------------------------------------- push trigger -----

async function resolveContactEmail(appt) {
  if (appt.contact_email) return appt.contact_email;
  if (!appt.contact_id) return "";
  const snap = await db.collection("Contact").doc(appt.contact_id).get();
  return snap.exists ? String(snap.data().email || "").toLowerCase() : "";
}

/**
 * Appointment written -> mirror to the owner's Google / Outlook calendar.
 * Pure decision logic is split out (decidePush) so it can be unit tested.
 */
function decidePush(before, after) {
  if (!before && !after) return { action: "none" };
  if (!after) {
    // deleted in the CRM
    if (OAUTH_PROVIDERS.has(before.external_provider) && before.external_id && before.external_connection_id) {
      return { action: "delete", appt: before };
    }
    return { action: "none" };
  }
  if (after.sync_to_google === false) return { action: "none" }; // per-appointment opt-out (legacy field name)
  if (after.source === "calcom" || after.source === "calendly") return { action: "none" }; // read-only providers
  if (after.external_provider && !OAUTH_PROVIDERS.has(after.external_provider)) return { action: "none" };
  if (!after.start_time) return { action: "none" };
  if (after.sync_hash && after.sync_hash === contentHash(after)) return { action: "none" }; // already in sync / written by sync
  if (!after.owner_uid && !after.external_connection_id) return { action: "none" };
  return { action: after.external_id ? "update" : "create", appt: after };
}

/** Picks the connection a brand-new appointment is written to: first healthy, push-enabled two-way connection. */
async function pickPushConnection(appt) {
  if (appt.external_connection_id) return loadConnection(appt.external_connection_id);
  for (const provider of ["google", "outlook"]) {
    const conn = await loadConnection(connectionId(appt.owner_uid, appt.sub_account_id, provider));
    if (conn && conn.status !== "needs_reauth" && conn.push_enabled !== false) return conn;
  }
  return null;
}

async function pushAppointment(event, { fetchImpl = fetch } = {}) {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  const docId = event.params.docId;
  const decision = decidePush(before, after);
  if (decision.action === "none") return;

  const appt = { id: docId, ...decision.appt };
  const conn = await pickPushConnection(appt);
  if (!conn || !OAUTH_PROVIDERS.has(conn.provider) || conn.status === "needs_reauth" || conn.push_enabled === false) return;
  const adapter = PROVIDERS[conn.provider];
  const calendarId = appt.external_calendar_id || conn.write_calendar_id || (conn.provider === "google" ? "primary" : undefined);

  try {
    const token = await getAccessToken(conn);
    if (decision.action === "delete") {
      await adapter.remove({ token, externalId: appt.external_id, calendarId, fetchImpl });
      return;
    }
    // Outlook has no "cancelled" flag for an organizer's own event: cancelling in the CRM removes it from the calendar.
    if (conn.provider === "outlook" && appt.status === "cancelled") {
      if (appt.external_id) await adapter.remove({ token, externalId: appt.external_id, fetchImpl });
      await db.collection("Appointment").doc(docId).set({ sync_hash: contentHash(appt), last_synced_at: new Date().toISOString() }, { merge: true });
      return;
    }
    appt.contact_email = await resolveContactEmail(appt);
    const result =
      decision.action === "update"
        ? await adapter.update({ token, externalId: appt.external_id, appointment: appt, calendarId, fetchImpl })
        : await adapter.create({ token, appointment: appt, calendarId, fetchImpl });
    await db.collection("Appointment").doc(docId).set(
      {
        external_provider: conn.provider,
        external_id: result.external_id,
        external_connection_id: conn.id,
        external_calendar_id: calendarId || "primary",
        external_updated: result.external_updated || null,
        external_url: result.external_url || null,
        // Google Meet / Teams link created with the event (booking calendars with a video provider).
        ...(result.meeting_url ? { meeting_url: result.meeting_url } : {}),
        sync_hash: contentHash(appt),
        sync_error: null,
        last_synced_at: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn(`[calendar] push failed for appointment ${docId}:`, err.message);
    if (err instanceof ProviderError && err.code === "auth") await markStatus(conn, "needs_reauth", err.message);
    await db.collection("Appointment").doc(docId).set({ sync_error: String(err.message).slice(0, 200) }, { merge: true }).catch(() => {});
  }
}

// ------------------------------------------------------- callables --------

function returnUrlFrom(request) {
  return validateReturnUrl(request.data?.returnUrl);
}

function requireOAuthProvider(value) {
  const id = requireProvider(value || "google");
  if (!OAUTH_PROVIDERS.has(id)) throw new HttpsError("invalid-argument", `${id} connects with an API key, not OAuth.`);
  return id;
}

/** Step 1 of Google / Outlook connect: returns the consent URL. */
const startCalendarOAuth = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const accountId = caller.accountId;
  const provider = requireOAuthProvider(request.data?.provider);
  const returnUrl = returnUrlFrom(request);
  const cfg = oauthCfg(provider);
  if (!cfg.clientId() || !cfg.clientSecret()) {
    throw new HttpsError("failed-precondition", `${PROVIDERS[provider].label} OAuth is not configured on the server. See CALENDAR_SYNC.md.`);
  }

  const state = randomUrlSafe(32);
  const codeVerifier = randomUrlSafe(48);
  const redirectUri = oauthRedirectUri("calendar");
  await db.collection(STATES).doc(state).set({
    kind: "calendar",
    uid: caller.uid,
    sub_account_id: accountId,
    provider,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    return_url: returnUrl,
    expires_at: Date.now() + STATE_TTL_MS,
    created_at: new Date().toISOString(),
  });

  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId(),
    redirect_uri: redirectUri,
    scope: (provider === "outlook" ? OUTLOOK_SCOPES : GOOGLE_SCOPES).join(" "),
    state,
    code_challenge: pkceChallenge(codeVerifier),
    code_challenge_method: "S256",
    ...(provider === "outlook" ? { prompt: "select_account" } : { access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true" }),
  });
  return { url: `${cfg.authUrl()}?${params}` };
});

function redirectBack(res, returnUrl, params) {
  const url = new URL(returnUrl);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, String(v));
  const fullUrl = url.toString();
  const isSuccess = Boolean(params.calendar_connected);
  const payload = JSON.stringify({
    type: isSuccess ? "CALENDAR_OAUTH_SUCCESS" : "CALENDAR_OAUTH_ERROR",
    provider: params.calendar_connected || params.calendar_provider || "",
    email: params.calendar_email || "",
    error: params.calendar_error || null,
  });

  res
    .status(200)
    .set("Content-Type", "text/html; charset=utf-8")
    .set("Cache-Control", "no-store")
    .send(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>${isSuccess ? "Calendar Connected" : "Connection Error"}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #f8fafc; color: #1e293b; text-align: center; }
    .card { background: #fff; padding: 32px; border-radius: 16px; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1); max-width: 400px; }
  </style>
</head>
<body>
  <div class="card">
    <h3>${isSuccess ? "Connected!" : "Connection Error"}</h3>
    <p>${isSuccess ? "Your calendar was connected successfully. Closing window..." : escapeHtml(params.calendar_error || "Connection failed")}</p>
  </div>
  <script>
    try {
      if (window.opener && window.opener !== window) {
        window.opener.postMessage(${payload}, '*');
        setTimeout(function() { window.close(); }, 600);
      } else {
        window.location.replace(${JSON.stringify(fullUrl)});
      }
    } catch (e) {
      window.location.replace(${JSON.stringify(fullUrl)});
    }
  </script>
</body>
</html>`);
}

const escapeHtml = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Google / Microsoft redirect here after consent. Register this exact URL as a redirect URI in both apps. */
const calendarOAuthCallback = onRequest({ secrets: MAILBOX_SECRETS, timeoutSeconds: 120 }, async (req, res) => {
  const { code, state, error, error_description: errorDescription } = req.query || {};
  let returnUrl = null;
  let provider = "google";
  try {
    if (!state || typeof state !== "string") throw new Error("Missing OAuth state.");
    const stateRef = db.collection(STATES).doc(state);
    const stateSnap = await stateRef.get();
    if (!stateSnap.exists) throw new Error("This connection link has expired or was already used. Please try again.");
    const st = stateSnap.data();
    await stateRef.delete(); // single use
    if (st.kind !== "calendar") throw new Error("Invalid connection request.");
    returnUrl = st.return_url;
    provider = OAUTH_PROVIDERS.has(st.provider) ? st.provider : "google";
    if (Date.now() > Number(st.expires_at || 0)) throw new Error("The connection request expired. Please try again.");
    if (error) throw new Error(error === "access_denied" ? "Permission was not granted." : String(errorDescription || error));
    if (!code || typeof code !== "string") throw new Error("Missing authorization code.");

    const cfg = oauthCfg(provider);
    const { ok, body: tokens } = await postForm(cfg.tokenUrl(), {
      grant_type: "authorization_code",
      code,
      redirect_uri: st.redirect_uri,
      client_id: cfg.clientId(),
      client_secret: cfg.clientSecret(),
      code_verifier: st.code_verifier,
      ...(provider === "outlook" ? { scope: OUTLOOK_SCOPES.join(" ") } : {}),
    });
    if (!ok || !tokens.access_token) throw new Error(`${PROVIDERS[provider].label} token exchange failed: ${providerErrorMessage(tokens, "unknown error")}`);

    let email = "";
    let displayName = "";
    let canList = true;
    if (provider === "google") {
      if (tokens.scope && !/auth\/calendar(\.events)?(\s|$)/.test(tokens.scope)) {
        await revokeGoogleToken(tokens.refresh_token || tokens.access_token);
        throw new Error('Calendar permission was not granted. Tick "See, edit, share and permanently delete calendar events" on the Google consent screen.');
      }
      canList = !tokens.scope || /calendar\.calendarlist|auth\/calendar(\s|$)|calendar\.readonly/.test(tokens.scope);
      const info = await getJson("https://openidconnect.googleapis.com/v1/userinfo", tokens.access_token);
      email = String(info.email || "").toLowerCase();
      displayName = info.name || "";
    } else {
      if (tokens.scope && !/Calendars\.ReadWrite/i.test(tokens.scope)) throw new Error("Calendar permission was not granted on the Microsoft consent screen.");
      const me = await getJson("https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName", tokens.access_token);
      email = String(me.mail || me.userPrincipalName || "").toLowerCase();
      displayName = me.displayName || "";
    }
    if (!email) throw new Error(`${PROVIDERS[provider].label} did not return the account's email address.`);

    const key = encKey();
    const id = connectionId(st.uid, st.sub_account_id, provider);
    const ref = db.collection(CONNECTIONS).doc(id);
    const existing = (await ref.get()).data() || null;
    const sameAccount = existing && existing.email === email;
    const refreshToken = tokens.refresh_token || (sameAccount ? decryptToken(existing.refresh_token_enc, key) : null);
    if (!refreshToken) throw new Error(`${PROVIDERS[provider].label} did not return a refresh token. Remove Nirantar from the account's connected apps and try again.`);

    const now = new Date().toISOString();
    await ref.set({
      uid: st.uid,
      sub_account_id: st.sub_account_id,
      provider,
      email,
      display_name: displayName,
      status: "connected",
      last_error: null,
      refresh_token_enc: encryptToken(refreshToken, key),
      access_token_enc: encryptToken(tokens.access_token, key),
      access_token_expires_at: Date.now() + Math.max(60, Number(tokens.expires_in || 3600) - 60) * 1000,
      can_list_calendars: canList,
      // Settings survive a reconnect of the same account; a different account starts clean.
      sync_tokens: sameAccount ? existing.sync_tokens || {} : {},
      sync_mode: sameAccount && SYNC_MODES.has(existing.sync_mode) ? existing.sync_mode : "two_way",
      write_calendar_id: sameAccount ? existing.write_calendar_id || null : null,
      read_calendar_ids: sameAccount ? existing.read_calendar_ids || [] : [],
      all_day_blocks: sameAccount ? existing.all_day_blocks !== false : true,
      push_enabled: existing?.push_enabled !== false,
      connected_at: sameAccount ? existing.connected_at || now : now,
      updated_at: now,
      sync_lock_until: 0,
    });

    try {
      await syncConnection({ id });
    } catch (e) {
      console.warn("[calendar] initial sync failed:", e.message); // connection is saved; scheduler / "Sync now" retries
    }
    redirectBack(res, returnUrl, { calendar_connected: provider, calendar_email: email });
  } catch (err) {
    console.error("[calendar] OAuth callback failed:", err.message);
    if (returnUrl) return redirectBack(res, returnUrl, { calendar_error: err.message || "Connection failed", calendar_provider: provider });
    res
      .status(400)
      .set("Cache-Control", "no-store")
      .send(
        `<!doctype html><meta charset="utf-8"><title>Calendar connection failed</title>` +
          `<body style="font-family:sans-serif;padding:40px"><h2>Calendar connection failed</h2><p>${escapeHtml(err.message)}</p>` +
          `<p>Close this tab and try again from Nirantar.</p></body>`
      );
  }
});

/** Cal.com / Calendly: validate the key against the provider, store it encrypted, import. */
const connectCalendarApiKey = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 120 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const provider = requireProvider(request.data?.provider);
  if (!API_KEY_PROVIDERS.has(provider)) throw new HttpsError("invalid-argument", `${provider} connects with OAuth, not an API key.`);
  const apiKey = typeof request.data?.apiKey === "string" ? request.data.apiKey.trim() : "";
  if (apiKey.length < 10 || apiKey.length > 4096 || /\s/.test(apiKey)) {
    throw new HttpsError("invalid-argument", "That does not look like a valid API key / access token.");
  }

  let identity;
  try {
    identity = await PROVIDERS[provider].identify({ apiKey });
  } catch (err) {
    if (err instanceof ProviderError && err.code === "auth") {
      throw new HttpsError("invalid-argument", `${PROVIDERS[provider].label} rejected this key. Check it and try again.`);
    }
    throw new HttpsError("unavailable", `${PROVIDERS[provider].label}: ${err.message}`);
  }

  const id = connectionId(caller.uid, caller.accountId, provider);
  const now = new Date().toISOString();
  const existing = await loadConnection(id);
  await db.collection(CONNECTIONS).doc(id).set({
    uid: caller.uid,
    sub_account_id: caller.accountId,
    provider,
    email: identity.email || "",
    display_name: identity.displayName || "",
    user_uri: identity.userUri || null,
    status: "connected",
    last_error: null,
    api_key_enc: encryptToken(apiKey, encKey()),
    sync_mode: existing && SYNC_MODES.has(existing.sync_mode) ? existing.sync_mode : "two_way", // import mode: two_way = create contacts + run workflows
    connected_at: existing?.connected_at || now,
    updated_at: now,
    sync_lock_until: 0,
  });

  let summary = null;
  try {
    summary = await syncConnection({ id });
  } catch (err) {
    console.warn("[calendar] initial sync failed:", err.message);
  }
  return { success: true, provider, email: identity.email || "", summary };
});

const listCalendarConnections = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "view");
  const targetUid = (caller.role === "admin" || caller.role === "owner") && request.data?.userId ? request.data.userId : caller.uid;
  const snap = await db.collection(CONNECTIONS).where("uid", "==", targetUid).where("sub_account_id", "==", caller.accountId).get();
  return {
    connections: snap.docs.map((d) => publicView({ id: d.id, ...d.data() })).filter((c) => ALL_PROVIDERS.has(c.provider)),
    configured: { google: Boolean(oauthCfg("google").clientId()), outlook: Boolean(oauthCfg("outlook").clientId()) },
  };
});

/** Lists the provider's calendars so the user can choose a booking calendar and conflict calendars. */
const listProviderCalendars = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 60 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "view");
  const provider = requireOAuthProvider(request.data?.provider);
  const conn = await loadConnection(connectionId(caller.uid, caller.accountId, provider));
  if (!conn) throw new HttpsError("failed-precondition", `${PROVIDERS[provider].label} is not connected.`);
  try {
    const token = await getAccessToken(conn);
    return { calendars: await PROVIDERS[provider].listCalendars({ token }) };
  } catch (err) {
    if (err instanceof ProviderError && err.code === "auth") {
      throw new HttpsError("permission-denied", "Reconnect this calendar to grant permission to list your calendars.");
    }
    throw new HttpsError("unavailable", err.message);
  }
});

/** Mode, booking calendar, conflict calendars, all-day handling, push on/off. */
const updateCalendarSettings = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 300 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const provider = requireProvider(request.data?.provider);
  const conn = await loadConnection(connectionId(caller.uid, caller.accountId, provider));
  if (!conn) throw new HttpsError("failed-precondition", `${PROVIDERS[provider].label} is not connected.`);
  const d = request.data || {};
  const patch = { updated_at: new Date().toISOString() };

  if (d.sync_mode !== undefined) {
    if (!SYNC_MODES.has(d.sync_mode)) throw new HttpsError("invalid-argument", "sync_mode must be one_way, two_way or disabled_triggers.");
    patch.sync_mode = d.sync_mode;
  }
  if (d.push_enabled !== undefined) patch.push_enabled = d.push_enabled !== false;
  if (d.all_day_blocks !== undefined) patch.all_day_blocks = d.all_day_blocks !== false;
  const idOk = (v) => typeof v === "string" && v.length > 0 && v.length < 500;
  if (d.write_calendar_id !== undefined) {
    if (d.write_calendar_id !== null && !idOk(d.write_calendar_id)) throw new HttpsError("invalid-argument", "Invalid calendar id.");
    patch.write_calendar_id = d.write_calendar_id;
  }
  if (d.read_calendar_ids !== undefined) {
    if (!Array.isArray(d.read_calendar_ids) || d.read_calendar_ids.length > 25 || !d.read_calendar_ids.every(idOk)) {
      throw new HttpsError("invalid-argument", "read_calendar_ids must be a list of up to 25 calendar ids.");
    }
    patch.read_calendar_ids = d.read_calendar_ids;
  }
  await db.collection(CONNECTIONS).doc(conn.id).set(patch, { merge: true });

  // New calendars start with a full pull; removed ones stop syncing (their imported appointments are kept).
  let summary = null;
  if (OAUTH_PROVIDERS.has(provider) && (patch.write_calendar_id !== undefined || patch.read_calendar_ids !== undefined)) {
    try {
      summary = await syncConnection({ id: conn.id });
    } catch (err) {
      console.warn("[calendar] sync after settings change failed:", err.message);
    }
  }
  return { success: true, connection: publicView({ ...conn, ...patch }), summary };
});

const syncCalendarNow = onCall({ secrets: MAILBOX_SECRETS, timeoutSeconds: 300 }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const snap = await db.collection(CONNECTIONS).where("uid", "==", caller.uid).where("sub_account_id", "==", caller.accountId).get();
  const results = {};
  for (const d of snap.docs) {
    const conn = { id: d.id, ...d.data() };
    if (request.data?.provider && conn.provider !== request.data.provider) continue;
    try {
      results[conn.provider] = await syncConnection(conn);
    } catch (err) {
      results[conn.provider] = { error: err.message };
    }
  }
  return { success: true, results };
});

const disconnectCalendar = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const caller = await requirePermission(request, request.data?.accountId, "calendars", "edit");
  const provider = requireProvider(request.data?.provider);
  const conn = await loadConnection(connectionId(caller.uid, caller.accountId, provider));
  if (!conn) return { success: true, provider, alreadyDisconnected: true };
  if (provider === "google" && conn.refresh_token_enc) {
    try {
      await revokeGoogleToken(decryptToken(conn.refresh_token_enc, encKey()));
    } catch (err) {
      console.warn("[calendar] Could not revoke Google token, deleting anyway:", err.message);
    }
  }
  await db.collection(CONNECTIONS).doc(conn.id).delete();
  // Audit log (Settings > Audit Logs > Integrations).
  await require("./audit/events").integrationChanged({ accountId: caller.accountId, actor: caller, action: "integration.disconnected", name: `${provider} calendar`, summary: `Disconnected their ${provider} calendar`, request });
  // Imported appointments are kept; they simply stop syncing. (Microsoft has no per-app revoke endpoint.)
  return { success: true, provider };
});

// ------------------------------------------------- triggers / schedule ----

const appointmentCalendarPush = onDocumentWritten(
  { document: "Appointment/{docId}", secrets: MAILBOX_SECRETS, retry: false },
  (event) => pushAppointment(event)
);

/** Every 15 minutes: pull new changes for every healthy connection. */
const calendarSyncScheduled = onSchedule(
  { schedule: "every 15 minutes", secrets: MAILBOX_SECRETS, timeoutSeconds: 540, memory: "512MiB" },
  async () => {
    const snap = await db.collection(CONNECTIONS).where("status", "in", ["connected", "error"]).get();
    const conns = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const queue = [...conns];
    const worker = async () => {
      while (queue.length) {
        const conn = queue.shift();
        try {
          await syncConnection(conn);
        } catch (err) {
          console.warn(`[calendar] scheduled sync failed for ${conn.id}:`, err.message);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }
);

module.exports = {
  // Cloud Functions
  startCalendarOAuth,
  calendarOAuthCallback,
  connectCalendarApiKey,
  listCalendarConnections,
  syncCalendarNow,
  listProviderCalendars,
  updateCalendarSettings,
  disconnectCalendar,
  appointmentCalendarPush,
  calendarSyncScheduled,
  // exported for unit tests
  contentHash,
  decidePush,
  applyExternalEvent,
  syncConnection,
  pushAppointment,
  connectionId,
  publicView,
  getAccessToken,
  readCalendarIds,
  loadConnection,
  findContactByEmail,
  createContactFromGuest,
  OAUTH_PROVIDERS,
};
