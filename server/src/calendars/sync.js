/**
 * Calendar sync on the VPS: port of functions/src/calendarSync.js. Off unless CALENDAR_SYNC_ENABLED=true and the
 * provider's OAuth client is configured (GOOGLE_CALENDAR_CLIENT_ID / _SECRET, MICROSOFT_CALENDAR_CLIENT_ID / _SECRET).
 *
 *   Google / Outlook  two-way. Pull: incremental (Google syncToken; Outlook calendarView + reconcile of vanished events)
 *                     into `appointments` every 15 minutes and on "Sync now". Push: every appointment write (outbox
 *                     appointment.*) whose mirrored fields changed is queued (calendar_push_queue, in the outbox
 *                     transaction) and sent to the owner's calendar by the worker outside any transaction.
 *   Cal.com, Calendly one-way import with an API key / personal access token.
 *
 * Same rules as Firebase: tokens sealed at rest (AES-256-GCM, CREDENTIALS_KEY, src/lib/secretBox.js) and never returned;
 * OAuth = authorization code + PKCE with a single-use 10-minute state; loop prevention by `sync_hash` (hash of the
 * mirrored fields); unpushed local edits win over the provider's version; one_way connections never touch contacts or
 * run workflows (automation_skip), disabled_triggers create contacts without workflows. Provider adapters are the
 * vendored Firebase ones (./vendor/providers.cjs), so mapping is identical.
 */
import { BRAND } from "../lib/brand.js";
import { createHash, randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { parseContactInput } from "../lib/contactModel.js";
import { createSecretBox } from "../lib/secretBox.js";
import { insertContact } from "../repo/contacts.js";
import { providers as P, appointmentDoc, appointmentRowFrom, iso, DAY } from "./model.js";
import { CalendarError } from "./booking.js";
import * as repo from "./repo.js";

const { PROVIDERS, ProviderError } = P;
export const OAUTH_PROVIDERS = new Set(["google", "outlook"]);
const API_KEY_PROVIDERS = new Set(["calcom", "calendly"]);
const ALL_PROVIDERS = new Set(["google", "outlook", "calcom", "calendly"]);
const SYNC_MODES = new Set(["one_way", "two_way", "disabled_triggers"]);
const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com"]);
const GOOGLE_SCOPES = ["openid", "email", "profile", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];
const OUTLOOK_SCOPES = ["openid", "email", "profile", "offline_access", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/Calendars.ReadWrite"];
const ENDPOINTS = {
  google: { authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token" },
  outlook: { authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token" },
};
const STATE_TTL_MS = 10 * 60 * 1000;
const LOCK_MS = 5 * 60 * 1000;
const PULL_BACK_DAYS = 60;
const PULL_FORWARD_DAYS = 365;

export const connectionId = (uid, accountId, provider) => `${uid}_${accountId}_${provider}`;

function canonTime(v) {
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : String(v || "");
}

/** calendarSync.contentHash: hash of the fields mirrored to the provider. */
export function contentHash(a) {
  const payload = JSON.stringify([
    String(a.title || ""), String(a.description || ""), String(a.location || ""), canonTime(a.start_time), canonTime(a.end_time),
    String(a.status || "scheduled") === "cancelled" ? "cancelled" : "active",
  ]);
  return createHash("sha256").update(payload).digest("hex").slice(0, 32);
}

/** calendarSync.decidePush (pure). */
export function decidePush(before, after) {
  if (!before && !after) return { action: "none" };
  if (!after) {
    if (OAUTH_PROVIDERS.has(before.external_provider) && before.external_id && before.external_connection_id) return { action: "delete", appt: before };
    return { action: "none" };
  }
  if (after.sync_to_google === false) return { action: "none" };
  if (after.source === "calcom" || after.source === "calendly") return { action: "none" };
  if (after.external_provider && !OAUTH_PROVIDERS.has(after.external_provider)) return { action: "none" };
  if (!after.start_time) return { action: "none" };
  if (after.sync_hash && after.sync_hash === contentHash(after)) return { action: "none" };
  if (!after.owner_uid && !after.external_connection_id) return { action: "none" };
  return { action: after.external_id ? "update" : "create", appt: after };
}

/** CalendarConnections public view (no secrets). */
export function publicView(conn) {
  return {
    provider: conn.provider,
    label: PROVIDERS[conn.provider]?.label || conn.provider,
    two_way: PROVIDERS[conn.provider]?.twoWay === true,
    email: conn.email || "",
    display_name: conn.display_name || "",
    status: conn.status || "connected",
    last_error: conn.status === "needs_reauth" || conn.status === "error" ? conn.last_error || null : null,
    connected_at: iso(conn.connected_at),
    last_synced_at: iso(conn.last_synced_at),
    last_sync_summary: conn.last_sync_summary || null,
    push_enabled: conn.push_enabled !== false,
    sync_mode: SYNC_MODES.has(conn.sync_mode) ? conn.sync_mode : "two_way",
    write_calendar_id: conn.write_calendar_id || null,
    read_calendar_ids: Array.isArray(conn.read_calendar_ids) ? conn.read_calendar_ids : [],
    all_day_blocks: conn.all_day_blocks !== false,
    can_list_calendars: conn.can_list_calendars !== false,
  };
}

export function readCalendarIds(conn) {
  const write = conn.write_calendar_id || "primary";
  return Array.from(new Set([write, ...(Array.isArray(conn.read_calendar_ids) ? conn.read_calendar_ids : [])]));
}

const escapeHtml = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** The popup page the OAuth callback answers with (posts the result to the opener, like calendarSync.redirectBack). */
export function callbackPage(returnUrl, params) {
  let fullUrl = "";
  try {
    const url = new URL(returnUrl);
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, String(v));
    fullUrl = url.toString();
  } catch { /* no return url */ }
  const ok = Boolean(params.calendar_connected);
  const payload = JSON.stringify({ type: ok ? "CALENDAR_OAUTH_SUCCESS" : "CALENDAR_OAUTH_ERROR", provider: params.calendar_connected || params.calendar_provider || "", email: params.calendar_email || "", error: params.calendar_error || null }).replace(/</g, "\\u003c");
  const target = fullUrl ? JSON.stringify(new URL(fullUrl).origin).replace(/</g, "\\u003c") : "'*'";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${ok ? "Calendar Connected" : "Connection Error"}</title></head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;color:#1e293b;text-align:center">
<div><h3>${ok ? "Connected!" : "Connection Error"}</h3><p>${ok ? "Your calendar was connected successfully. Closing window..." : escapeHtml(params.calendar_error || "Connection failed")}</p></div>
<script>try{if(window.opener&&window.opener!==window){window.opener.postMessage(${payload},${target});setTimeout(function(){window.close()},600)}else if(${JSON.stringify(fullUrl)}){window.location.replace(${JSON.stringify(fullUrl)})}}catch(e){}</script></body></html>`;
}

/**
 * createCalendarSync({ pool, config, fetchImpl?, log? }) -> the sync service used by the routes, the worker and the
 * booking path (live busy check, immediate push for the Meet / Teams link).
 */
export function createCalendarSync({ pool, config, fetchImpl = fetch, log = () => {} }) {
  const enabled = Boolean(config.syncEnabled);
  const box = createSecretBox(config.credentialsKey, { oldKeys: [config.credentialsKeyOld].filter(Boolean) });
  const client = (provider) => config.oauth?.[provider] || {};
  const configured = (provider) => enabled && Boolean(client(provider).clientId && client(provider).clientSecret);
  const off = () => new CalendarError(412, "failed-precondition", "Calendar sync is not switched on for this server yet.");

  async function postForm(url, form) {
    const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form).toString() });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  }
  async function getJson(url, token) {
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    if (!res.ok) throw new ProviderError(`HTTP ${res.status} from ${new URL(url).host}`, { status: res.status, code: res.status === 401 ? "auth" : "provider" });
    return res.json();
  }

  async function loadConnection(id) {
    return (await pool.query("SELECT * FROM calendar_connections WHERE id = $1", [id])).rows[0] || null;
  }
  async function patchConnection(id, patch) {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    const vals = keys.map((k) => (["sync_tokens", "last_sync_summary", "extra"].includes(k) && patch[k] !== null ? JSON.stringify(patch[k]) : patch[k]));
    await pool.query(`UPDATE calendar_connections SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = now() WHERE id = $1`, [id, ...vals]);
  }
  const markStatus = (conn, status, message) => patchConnection(conn.id, { status, last_error: message ? String(message).slice(0, 300) : null });

  /** A fresh access token (refreshes and re-seals; Microsoft rotates refresh tokens). */
  async function getAccessToken(conn) {
    if (conn.access_token_enc && Number(conn.access_token_expires_at || 0) > Date.now() + 60000) return box.open(conn.access_token_enc);
    const refreshToken = conn.refresh_token_enc ? box.open(conn.refresh_token_enc) : null;
    if (!refreshToken) {
      await markStatus(conn, "needs_reauth", "No refresh token stored.");
      throw new ProviderError(`${PROVIDERS[conn.provider]?.label || "Calendar"} must be reconnected.`, { code: "auth" });
    }
    const c = client(conn.provider);
    const { ok, body } = await postForm(ENDPOINTS[conn.provider].tokenUrl, {
      grant_type: "refresh_token", refresh_token: refreshToken, client_id: c.clientId, client_secret: c.clientSecret,
      ...(conn.provider === "outlook" ? { scope: OUTLOOK_SCOPES.join(" ") } : {}),
    });
    if (!ok || !body.access_token) {
      if (body?.error === "invalid_grant" || body?.error === "unauthorized_client") {
        await markStatus(conn, "needs_reauth", body.error_description || body.error);
        throw new ProviderError(`${PROVIDERS[conn.provider]?.label} connection (${conn.email}) expired or was revoked. Reconnect it.`, { code: "auth" });
      }
      throw new ProviderError(`${PROVIDERS[conn.provider]?.label}: could not refresh access token.`, { code: "provider" });
    }
    const patch = { access_token_enc: box.seal(body.access_token), access_token_expires_at: Date.now() + Math.max(60, Number(body.expires_in || 3600) - 60) * 1000, status: "connected", last_error: null };
    if (body.refresh_token) patch.refresh_token_enc = box.seal(body.refresh_token);
    await patchConnection(conn.id, patch);
    Object.assign(conn, patch);
    return body.access_token;
  }

  /* ---- pull --------------------------------------------------------------------------------------------------- */

  async function createContactFromGuest(tx, conn, guest) {
    const email = String(guest.email || "").toLowerCase();
    const own = String(conn.email || "").toLowerCase();
    if (!email || email === own) return null;
    const domain = email.split("@")[1] || "";
    if (domain && domain === (own.split("@")[1] || "") && !FREE_MAIL.has(domain)) return null; // a colleague, not a lead
    const [first, ...rest] = String(guest.name || "").trim().split(/\s+/).filter(Boolean);
    return insertContact(tx, {
      accountId: conn.sub_account_id, agencyId: null, actorUid: null, source: "calendar_sync",
      input: parseContactInput({ first_name: first || email.split("@")[0], last_name: rest.join(" "), email, status: "lead", source: `${PROVIDERS[conn.provider]?.label || "Calendar"} invite` }),
    });
  }

  /** calendarSync.applyExternalEvent -> "created" | "updated" | "cancelled" | "skipped" */
  async function applyExternalEvent(conn, mapped, rawEvent, ctx = {}) {
    if (!mapped || !mapped.external_id) return "skipped";
    const accountId = conn.sub_account_id;
    const provider = conn.provider;
    const calendarId = ctx.calendarId || conn.write_calendar_id || "primary";
    const mode = SYNC_MODES.has(conn.sync_mode) ? conn.sync_mode : "two_way";
    const now = new Date().toISOString();
    return withTx(pool, { type: "calendar_sync", id: conn.id, source: provider }, async (tx) => {
      let existing = (await tx.query(
        `SELECT * FROM appointments WHERE sub_account_id = $1 AND external_provider = $2 AND external_id = $3
          AND (external_connection_id IS NULL OR external_connection_id = $4) LIMIT 1 FOR UPDATE`,
        [accountId, provider, mapped.external_id, conn.id],
      )).rows[0];
      if (!existing && provider === "google") {
        const crmId = rawEvent?.extendedProperties?.private?.nirantar_appointment_id;
        if (crmId) {
          const r = await repo.getAppointment(tx, accountId, String(crmId), { forUpdate: true });
          if (r && !r.external_id) existing = r;
        }
      }
      if (!existing && provider === "outlook" && mapped.fields?.start_time) {
        existing = (await tx.query(
          `SELECT * FROM appointments WHERE sub_account_id = $1 AND owner_uid = $2 AND external_id IS NULL AND title = $3 AND start_time = $4
            AND updated_at > now() - interval '10 minutes' LIMIT 1 FOR UPDATE`,
          [accountId, conn.uid, mapped.fields.title || "", mapped.fields.start_time],
        )).rows[0];
      }
      if (existing) {
        const cur = appointmentDoc(existing);
        if (mapped.cancelled) {
          if (cur.status === "cancelled") return "skipped";
          await repo.updateAppointment(tx, accountId, cur.id, { columns: { status: "cancelled", external_updated: mapped.external_updated || cur.external_updated || null, sync_hash: contentHash({ ...cur, status: "cancelled" }), last_synced_at: now } });
          return "cancelled";
        }
        if (cur.external_updated && mapped.external_updated && cur.external_updated === mapped.external_updated && cur.external_calendar_id) return "skipped";
        if (cur.sync_hash && cur.sync_hash !== contentHash(cur)) return "skipped"; // unpushed local edit wins
        const fields = { ...mapped.fields };
        if (cur.contact_id) { delete fields.contact_name; delete fields.contact_email; }
        if (cur.type && cur.type !== "other") delete fields.type;
        const next = { ...cur, ...fields };
        const { columns, extra } = appointmentRowFrom({
          ...fields, external_provider: provider, external_id: mapped.external_id, external_connection_id: conn.id, external_calendar_id: calendarId,
          external_updated: mapped.external_updated || null, external_url: mapped.external_url || cur.external_url || null, sync_hash: contentHash(next), last_synced_at: now,
        });
        await repo.updateAppointment(tx, accountId, cur.id, { columns, extra });
        return "updated";
      }
      if (mapped.cancelled || !mapped.fields.start_time) return "skipped";
      let contact = null;
      if (mode !== "one_way") {
        const guests = mapped.guests || (mapped.fields.contact_email ? [{ email: mapped.fields.contact_email, name: mapped.fields.contact_name }] : []);
        for (const g of guests) {
          contact = await repo.findContactByEmail(tx, accountId, g.email);
          if (contact) break;
        }
        if (!contact) for (const g of guests) { contact = await createContactFromGuest(tx, conn, g); if (contact) break; }
      }
      const { columns, extra } = appointmentRowFrom({
        ...mapped.fields,
        contact_id: contact ? contact.id : null,
        contact_name: contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || mapped.fields.contact_name || "" : mode === "one_way" ? "" : mapped.fields.contact_name || "",
        assigned_to: conn.email || "", owner_uid: conn.uid, source: provider, sync_display: mode === "one_way" ? "muted" : null, automation_skip: mode !== "two_way",
        external_provider: provider, external_id: mapped.external_id, external_connection_id: conn.id, external_calendar_id: calendarId,
        external_updated: mapped.external_updated || null, external_url: mapped.external_url || null, sync_hash: contentHash(mapped.fields), last_synced_at: now,
      });
      await repo.insertAppointment(tx, { accountId, columns, extra });
      return "created";
    });
  }

  /** Outlook has no deletion feed: anything inside the pulled window that vanished upstream is cancelled. */
  async function reconcileMissing(conn, calendarId, seenIds, timeMin, timeMax) {
    const { rows } = await pool.query(
      `SELECT * FROM appointments WHERE sub_account_id = $1 AND external_connection_id = $2 AND coalesce(external_calendar_id, 'primary') = $3
          AND status <> 'cancelled' AND external_id IS NOT NULL AND start_time BETWEEN $4 AND $5 AND (last_synced_at IS NULL OR last_synced_at < now() - interval '10 minutes')`,
      [conn.sub_account_id, conn.id, calendarId, timeMin, timeMax],
    );
    let n = 0;
    for (const r of rows) {
      const a = appointmentDoc(r);
      if (seenIds.has(a.external_id)) continue;
      if (a.sync_hash && a.sync_hash !== contentHash(a)) continue;
      await withTx(pool, { type: "calendar_sync", id: conn.id }, (tx) => repo.updateAppointment(tx, conn.sub_account_id, a.id, { columns: { status: "cancelled", sync_hash: contentHash({ ...a, status: "cancelled" }), last_synced_at: new Date().toISOString() } }));
      n += 1;
    }
    return n;
  }

  /** Pulls everything new from one connection (calendarSync.syncConnection). */
  async function syncConnection(id) {
    const locked = (await pool.query(
      `UPDATE calendar_connections SET sync_lock_until = now() + make_interval(secs => $2)
        WHERE id = $1 AND status <> 'needs_reauth' AND (sync_lock_until IS NULL OR sync_lock_until < now()) RETURNING *`,
      [id, LOCK_MS / 1000],
    )).rows[0];
    if (!locked) return { skipped: true };
    const conn = locked;
    const counts = { created: 0, updated: 0, cancelled: 0, skipped: 0 };
    const timeMin = new Date(Date.now() - PULL_BACK_DAYS * DAY).toISOString();
    const timeMax = new Date(Date.now() + PULL_FORWARD_DAYS * DAY).toISOString();
    const patch = {};
    try {
      const batches = [];
      const adapter = PROVIDERS[conn.provider];
      if (OAUTH_PROVIDERS.has(conn.provider)) {
        const token = await getAccessToken(conn);
        const tokens = { ...(conn.sync_tokens || {}) };
        for (const calendarId of readCalendarIds(conn)) {
          let pulled;
          try {
            pulled = await adapter.pull({ token, calendarId, syncToken: tokens[calendarId] || null, timeMin, timeMax, fetchImpl });
          } catch (err) {
            if (err.code === "gone") pulled = await adapter.pull({ token, calendarId, syncToken: null, timeMin, timeMax, fetchImpl });
            else if (calendarId !== (conn.write_calendar_id || "primary") && (err.status === 404 || err.status === 403)) continue;
            else throw err;
          }
          if (pulled.nextSyncToken) tokens[calendarId] = pulled.nextSyncToken;
          batches.push({ calendarId, rows: pulled.events.map((raw) => ({ raw, mapped: adapter.map(raw, { timeZone: pulled.timeZone }) })), reconcile: conn.provider === "outlook" && pulled.complete !== false });
        }
        patch.sync_tokens = tokens;
      } else {
        const apiKey = box.open(conn.api_key_enc);
        const pulled = await adapter.pull({ apiKey, userUri: conn.user_uri, timeMin, timeMax: new Date(Date.now() + 180 * DAY).toISOString(), fetchImpl });
        batches.push({ calendarId: conn.provider, rows: pulled.events.map((raw) => ({ raw, mapped: adapter.map(raw) })), reconcile: false });
      }
      for (const batch of batches) {
        const seen = new Set();
        for (const { raw, mapped } of batch.rows) {
          if (mapped?.external_id) seen.add(mapped.external_id);
          try {
            counts[await applyExternalEvent(conn, mapped, raw, { calendarId: batch.calendarId })] += 1;
          } catch (err) {
            counts.skipped += 1;
            log(`[calendar] could not apply event for ${conn.id}: ${err.message}`);
          }
        }
        if (batch.reconcile) counts.cancelled += await reconcileMissing(conn, batch.calendarId, seen, timeMin, timeMax);
      }
      await patchConnection(conn.id, { ...patch, status: "connected", last_error: null, last_synced_at: new Date().toISOString(), last_sync_summary: counts, sync_lock_until: null });
      return counts;
    } catch (err) {
      const needsReauth = err instanceof ProviderError && err.code === "auth";
      await patchConnection(conn.id, { status: needsReauth ? "needs_reauth" : "error", last_error: String(err.message || "Sync failed").slice(0, 300), sync_lock_until: null });
      throw err;
    }
  }

  /* ---- push --------------------------------------------------------------------------------------------------- */

  async function pickPushConnection(appt) {
    if (appt.external_connection_id) return loadConnection(appt.external_connection_id);
    for (const provider of ["google", "outlook"]) {
      const conn = await loadConnection(connectionId(appt.owner_uid, appt.sub_account_id, provider));
      if (conn && conn.status !== "needs_reauth" && conn.push_enabled !== false) return conn;
    }
    return null;
  }

  async function writeBack(appt, columns, extra = {}) {
    await withTx(pool, { type: "calendar_sync", source: "push" }, (tx) => repo.updateAppointment(tx, appt.sub_account_id, appt.id, { columns, extra }));
  }

  /** calendarSync.pushAppointment for one decision. -> the stored fields ({} when nothing was done) */
  async function pushDecision(decision) {
    if (decision.action === "none") return {};
    const appt = decision.appt;
    const conn = await pickPushConnection(appt);
    if (!conn || !OAUTH_PROVIDERS.has(conn.provider) || conn.status === "needs_reauth" || conn.push_enabled === false) return {};
    const adapter = PROVIDERS[conn.provider];
    const calendarId = appt.external_calendar_id || conn.write_calendar_id || (conn.provider === "google" ? "primary" : undefined);
    try {
      const token = await getAccessToken(conn);
      if (decision.action === "delete") {
        await adapter.remove({ token, externalId: appt.external_id, calendarId, fetchImpl });
        return {};
      }
      if (conn.provider === "outlook" && appt.status === "cancelled") {
        if (appt.external_id) await adapter.remove({ token, externalId: appt.external_id, fetchImpl });
        const cols = { sync_hash: contentHash(appt), last_synced_at: new Date().toISOString() };
        await writeBack(appt, cols);
        return cols;
      }
      if (!appt.contact_email && appt.contact_id) {
        appt.contact_email = (await pool.query("SELECT email FROM contacts WHERE sub_account_id = $1 AND id = $2", [appt.sub_account_id, appt.contact_id])).rows[0]?.email || "";
      }
      const result = decision.action === "update"
        ? await adapter.update({ token, externalId: appt.external_id, appointment: appt, calendarId, fetchImpl })
        : await adapter.create({ token, appointment: appt, calendarId, fetchImpl });
      const cols = {
        external_provider: conn.provider, external_id: result.external_id, external_connection_id: conn.id, external_calendar_id: calendarId || "primary",
        external_updated: result.external_updated || null, sync_hash: contentHash(appt), last_synced_at: new Date().toISOString(),
        ...(result.meeting_url ? { meeting_url: result.meeting_url } : {}),
      };
      await writeBack(appt, cols, { external_url: result.external_url || null, sync_error: null });
      return { ...cols, external_url: result.external_url || null };
    } catch (err) {
      log(`[calendar] push failed for appointment ${appt.id}: ${err.message}`);
      if (err instanceof ProviderError && err.code === "auth") await markStatus(conn, "needs_reauth", err.message);
      await writeBack(appt, {}, { sync_error: String(err.message).slice(0, 200) }).catch(() => {});
      return {};
    }
  }

  /** The old host's event after a reschedule moved the booking to another host (booking.reschedule records it). */
  async function removeOldEvent(appt) {
    const old = appt.removed_external;
    if (!old?.id || !OAUTH_PROVIDERS.has(old.provider) || !old.connection_id) return;
    const conn = await loadConnection(old.connection_id);
    if (conn) {
      try {
        await PROVIDERS[conn.provider].remove({ token: await getAccessToken(conn), externalId: old.id, calendarId: old.calendar_id || undefined, fetchImpl });
      } catch (err) {
        log(`[calendar] could not remove the old host's event: ${err.message}`);
      }
    }
    await writeBack(appt, {}, { removed_external: null });
  }

  /** Outbox handler: queues pushes in the outbox transaction (exactly once per event). */
  const pushHandler = {
    name: "calendar_push",
    topics: ["appointment.*"],
    async handle(ev, tx) {
      if (!enabled) return;
      const before = ev.before ? appointmentDoc(ev.before) : null;
      const after = ev.after && !ev.topic.endsWith(".purged") ? appointmentDoc(ev.after) : null;
      const decision = decidePush(before, after);
      if (decision.action === "none" && !after?.removed_external) return;
      // Only appointments that can reach a connected calendar are queued (most owners have none).
      const a = decision.appt || after;
      const ids = [a?.external_connection_id, a?.removed_external?.connection_id, ...(a?.owner_uid ? ["google", "outlook"].map((p) => connectionId(a.owner_uid, ev.sub_account_id, p)) : [])].filter(Boolean);
      if (!ids.length || !(await tx.query("SELECT 1 FROM calendar_connections WHERE id = ANY($1::text[]) LIMIT 1", [ids])).rowCount) return;
      await tx.query(
        "INSERT INTO calendar_push_queue (event_id, sub_account_id, appointment_id, before, after) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id) DO NOTHING",
        [ev.id, ev.sub_account_id, ev.entity_id, ev.before ? JSON.stringify(ev.before) : null, after ? JSON.stringify(ev.after) : null],
      );
    },
  };

  /** Worker: sends queued pushes (the appointment is read again, so a newer write wins). */
  async function drainPushQueue({ max = 50 } = {}) {
    const claimed = await withTx(pool, null, async (tx) => (await tx.query(
      `DELETE FROM calendar_push_queue WHERE id IN (SELECT id FROM calendar_push_queue WHERE available_at <= now() ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING *`,
      [max],
    )).rows);
    for (const item of claimed.sort((a, b) => Number(a.id) - Number(b.id))) {
      try {
        const before = item.before ? appointmentDoc(item.before) : null;
        const row = await repo.getAppointment(pool, item.sub_account_id, item.appointment_id);
        const current = row ? appointmentDoc(row) : null;
        if (current?.removed_external) await removeOldEvent(current);
        await pushDecision(decidePush(before, current));
      } catch (err) {
        log(`[calendar] queued push failed: ${err.message}`);
      }
    }
    return claimed.length;
  }

  /** Booking path: create the provider event now so the confirmation carries the Meet / Teams link. */
  async function pushNow(appt) {
    if (!enabled) return appt;
    const stored = await pushDecision({ action: "create", appt: { ...appt, sync_to_google: true } }).catch(() => ({}));
    await writeBack(appt, {}, { sync_to_google: true });
    return { ...appt, ...stored, sync_to_google: true };
  }

  /** Busy time straight from the members' connected calendars (catches events newer than the last pull). */
  async function liveBusy(accountId, members, fromMs, toMs, { excludeId = null } = {}) {
    if (!enabled) return null;
    const uids = members.map((m) => m.uid);
    const { rows } = await pool.query("SELECT * FROM calendar_connections WHERE sub_account_id = $1 AND uid = ANY($2::text[]) AND provider IN ('google', 'outlook') AND status = 'connected'", [accountId, uids]);
    if (!rows.length) return null;
    // Our own pushed events are already counted as appointments (or are the one being rescheduled, `excludeId`).
    void excludeId;
    const own = new Set((await pool.query("SELECT external_id FROM appointments WHERE sub_account_id = $1 AND external_id IS NOT NULL", [accountId])).rows.map((r) => String(r.external_id)));
    const out = {};
    await Promise.all(rows.map(async (conn) => {
      try {
        const token = await getAccessToken(conn);
        for (const calendarId of readCalendarIds(conn)) {
          let pulled;
          try {
            pulled = await PROVIDERS[conn.provider].pull({ token, calendarId, timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(), fetchImpl });
          } catch {
            continue;
          }
          for (const raw of pulled.events) {
            const m = PROVIDERS[conn.provider].map(raw, { timeZone: pulled.timeZone });
            if (!m || m.cancelled || m.fields.busy === false) continue;
            if (m.fields.all_day && conn.all_day_blocks === false) continue;
            if (raw?.extendedProperties?.private?.nirantar_appointment_id) continue;
            if (m.external_id && own.has(String(m.external_id))) continue;
            (out[conn.uid] ||= []).push({ start: new Date(m.fields.start_time).getTime(), end: new Date(m.fields.end_time).getTime() });
          }
        }
      } catch (err) {
        log(`[calendar] live busy check failed for ${conn.id}: ${err.message}`);
      }
    }));
    return out;
  }

  /* ---- connect / settings (the callables) --------------------------------------------------------------------- */

  function validateReturnUrl(raw) {
    let u;
    try { u = new URL(String(raw || "")); } catch { throw new CalendarError(400, "invalid-argument", "returnUrl must be a page of this app."); }
    const ok = config.ownOrigins.includes(u.origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(u.origin);
    if (!ok || !/^https?:$/.test(u.protocol)) throw new CalendarError(400, "invalid-argument", "returnUrl must be a page of this app.");
    return u.toString();
  }

  async function startOAuth({ uid, accountId, provider, returnUrl }) {
    if (!enabled) throw off();
    if (!OAUTH_PROVIDERS.has(provider)) throw new CalendarError(400, "invalid-argument", `${provider} connects with an API key, not OAuth.`);
    if (!configured(provider)) throw new CalendarError(412, "failed-precondition", `${PROVIDERS[provider].label} OAuth is not configured on the server.`);
    if (!config.redirectUri) throw new CalendarError(412, "failed-precondition", "CALENDAR_OAUTH_REDIRECT_URI (or PUBLIC_API_URL) is not set.");
    if (!box.configured) throw new CalendarError(412, "failed-precondition", "CREDENTIALS_KEY is not set: calendar tokens cannot be stored.");
    const back = validateReturnUrl(returnUrl);
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    await pool.query(
      "INSERT INTO calendar_oauth_states (state, uid, sub_account_id, provider, code_verifier, redirect_uri, return_url, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [state, uid, accountId, provider, verifier, config.redirectUri, back, new Date(Date.now() + STATE_TTL_MS)],
    );
    pool.query("DELETE FROM calendar_oauth_states WHERE expires_at < now() - interval '1 day'").catch(() => {});
    const params = new URLSearchParams({
      response_type: "code", client_id: client(provider).clientId, redirect_uri: config.redirectUri, scope: (provider === "outlook" ? OUTLOOK_SCOPES : GOOGLE_SCOPES).join(" "),
      state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      ...(provider === "outlook" ? { prompt: "select_account" } : { access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true" }),
    });
    return { url: `${ENDPOINTS[provider].authUrl}?${params}` };
  }

  /** GET /v1/calendar-oauth/callback -> { html, status } */
  async function oauthCallback({ code, state, error, error_description: errorDescription }) {
    let returnUrl = null;
    let provider = "google";
    try {
      if (!enabled) throw new Error("Calendar sync is not switched on for this server.");
      if (!state || typeof state !== "string") throw new Error("Missing OAuth state.");
      const st = (await pool.query("DELETE FROM calendar_oauth_states WHERE state = $1 RETURNING *", [state])).rows[0];
      if (!st) throw new Error("This connection link has expired or was already used. Please try again.");
      returnUrl = st.return_url;
      provider = OAUTH_PROVIDERS.has(st.provider) ? st.provider : "google";
      if (Date.now() > new Date(st.expires_at).getTime()) throw new Error("The connection request expired. Please try again.");
      if (error) throw new Error(error === "access_denied" ? "Permission was not granted." : String(errorDescription || error));
      if (!code || typeof code !== "string") throw new Error("Missing authorization code.");
      const c = client(provider);
      const { ok, body: tokens } = await postForm(ENDPOINTS[provider].tokenUrl, {
        grant_type: "authorization_code", code, redirect_uri: st.redirect_uri, client_id: c.clientId, client_secret: c.clientSecret, code_verifier: st.code_verifier,
        ...(provider === "outlook" ? { scope: OUTLOOK_SCOPES.join(" ") } : {}),
      });
      if (!ok || !tokens.access_token) throw new Error(`${PROVIDERS[provider].label} token exchange failed: ${tokens?.error_description || tokens?.error || "unknown error"}`);
      let email = "";
      let displayName = "";
      let canList = true;
      if (provider === "google") {
        if (tokens.scope && !/auth\/calendar(\.events)?(\s|$)/.test(tokens.scope)) throw new Error('Calendar permission was not granted. Tick "See, edit, share and permanently delete calendar events" on the Google consent screen.');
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
      const id = connectionId(st.uid, st.sub_account_id, provider);
      const existing = await loadConnection(id);
      const same = existing && existing.email === email;
      const refreshToken = tokens.refresh_token || (same && existing.refresh_token_enc ? box.open(existing.refresh_token_enc) : null);
      if (!refreshToken) throw new Error(`${PROVIDERS[provider].label} did not return a refresh token. Remove ${BRAND.name} from the account's connected apps and try again.`);
      await pool.query(
        `INSERT INTO calendar_connections (id, sub_account_id, uid, provider, email, display_name, status, last_error, refresh_token_enc, access_token_enc,
           access_token_expires_at, can_list_calendars, sync_tokens, sync_mode, write_calendar_id, read_calendar_ids, all_day_blocks, push_enabled, connected_at, sync_lock_until)
         VALUES ($1, $2, $3, $4, $5, $6, 'connected', NULL, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, NULL)
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, status = 'connected', last_error = NULL,
           refresh_token_enc = EXCLUDED.refresh_token_enc, access_token_enc = EXCLUDED.access_token_enc, access_token_expires_at = EXCLUDED.access_token_expires_at,
           can_list_calendars = EXCLUDED.can_list_calendars, sync_tokens = EXCLUDED.sync_tokens, sync_mode = EXCLUDED.sync_mode,
           write_calendar_id = EXCLUDED.write_calendar_id, read_calendar_ids = EXCLUDED.read_calendar_ids, all_day_blocks = EXCLUDED.all_day_blocks,
           push_enabled = EXCLUDED.push_enabled, connected_at = EXCLUDED.connected_at, sync_lock_until = NULL, updated_at = now()`,
        [id, st.sub_account_id, st.uid, provider, email, displayName, box.seal(refreshToken), box.seal(tokens.access_token),
          Date.now() + Math.max(60, Number(tokens.expires_in || 3600) - 60) * 1000, canList, JSON.stringify(same ? existing.sync_tokens || {} : {}),
          same && SYNC_MODES.has(existing.sync_mode) ? existing.sync_mode : "two_way", same ? existing.write_calendar_id || null : null,
          same ? existing.read_calendar_ids || [] : [], same ? existing.all_day_blocks !== false : true, existing?.push_enabled !== false,
          same ? existing.connected_at || new Date() : new Date()],
      );
      try { await syncConnection(id); } catch (e) { log(`[calendar] initial sync failed: ${e.message}`); }
      return { status: 200, html: callbackPage(returnUrl, { calendar_connected: provider, calendar_email: email }) };
    } catch (err) {
      log(`[calendar] OAuth callback failed: ${err.message}`);
      if (returnUrl) return { status: 200, html: callbackPage(returnUrl, { calendar_error: err.message || "Connection failed", calendar_provider: provider }) };
      return { status: 400, html: `<!doctype html><meta charset="utf-8"><title>Calendar connection failed</title><body style="font-family:sans-serif;padding:40px"><h2>Calendar connection failed</h2><p>${escapeHtml(err.message)}</p><p>Close this tab and try again from ${escapeHtml(BRAND.name)}.</p></body>` };
    }
  }

  async function connectApiKey({ uid, accountId, provider, apiKey }) {
    if (!enabled) throw off();
    if (!API_KEY_PROVIDERS.has(provider)) throw new CalendarError(400, "invalid-argument", `${provider} connects with OAuth, not an API key.`);
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (key.length < 10 || key.length > 4096 || /\s/.test(key)) throw new CalendarError(400, "invalid-argument", "That does not look like a valid API key / access token.");
    if (!box.configured) throw new CalendarError(412, "failed-precondition", "CREDENTIALS_KEY is not set: calendar keys cannot be stored.");
    let identity;
    try {
      identity = await PROVIDERS[provider].identify({ apiKey: key, fetchImpl });
    } catch (err) {
      if (err instanceof ProviderError && err.code === "auth") throw new CalendarError(400, "invalid-argument", `${PROVIDERS[provider].label} rejected this key. Check it and try again.`);
      throw new CalendarError(503, "unavailable", `${PROVIDERS[provider].label}: ${err.message}`);
    }
    const id = connectionId(uid, accountId, provider);
    await pool.query(
      `INSERT INTO calendar_connections (id, sub_account_id, uid, provider, email, display_name, user_uri, status, api_key_enc)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'connected', $8)
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, user_uri = EXCLUDED.user_uri, status = 'connected',
         last_error = NULL, api_key_enc = EXCLUDED.api_key_enc, sync_lock_until = NULL, updated_at = now()`,
      [id, accountId, uid, provider, identity.email || "", identity.displayName || "", identity.userUri || null, box.seal(key)],
    );
    let summary = null;
    try { summary = await syncConnection(id); } catch (err) { log(`[calendar] initial sync failed: ${err.message}`); }
    return { success: true, provider, email: identity.email || "", summary };
  }

  async function listConnections({ uid, accountId }) {
    const { rows } = await pool.query("SELECT * FROM calendar_connections WHERE uid = $1 AND sub_account_id = $2 ORDER BY provider", [uid, accountId]);
    return { connections: rows.map(publicView).filter((c) => ALL_PROVIDERS.has(c.provider)), configured: { google: configured("google"), outlook: configured("outlook") }, enabled };
  }

  async function ownConnection(uid, accountId, provider) {
    if (!ALL_PROVIDERS.has(provider)) throw new CalendarError(400, "invalid-argument", 'provider must be "google", "outlook", "calcom" or "calendly".');
    const conn = await loadConnection(connectionId(uid, accountId, provider));
    if (!conn) throw new CalendarError(412, "failed-precondition", `${PROVIDERS[provider].label} is not connected.`);
    return conn;
  }

  async function listProviderCalendars({ uid, accountId, provider }) {
    if (!enabled) throw off();
    if (!OAUTH_PROVIDERS.has(provider)) throw new CalendarError(400, "invalid-argument", `${provider} has no calendar list.`);
    const conn = await ownConnection(uid, accountId, provider);
    try {
      return { calendars: await PROVIDERS[provider].listCalendars({ token: await getAccessToken(conn), fetchImpl }) };
    } catch (err) {
      if (err instanceof ProviderError && err.code === "auth") throw new CalendarError(403, "permission-denied", "Reconnect this calendar to grant permission to list your calendars.");
      throw new CalendarError(503, "unavailable", err.message);
    }
  }

  async function updateSettings({ uid, accountId, provider, data }) {
    const conn = await ownConnection(uid, accountId, provider);
    const patch = {};
    if (data.sync_mode !== undefined) {
      if (!SYNC_MODES.has(data.sync_mode)) throw new CalendarError(400, "invalid-argument", "sync_mode must be one_way, two_way or disabled_triggers.");
      patch.sync_mode = data.sync_mode;
    }
    if (data.push_enabled !== undefined) patch.push_enabled = data.push_enabled !== false;
    if (data.all_day_blocks !== undefined) patch.all_day_blocks = data.all_day_blocks !== false;
    const idOk = (v) => typeof v === "string" && v.length > 0 && v.length < 500;
    if (data.write_calendar_id !== undefined) {
      if (data.write_calendar_id !== null && !idOk(data.write_calendar_id)) throw new CalendarError(400, "invalid-argument", "Invalid calendar id.");
      patch.write_calendar_id = data.write_calendar_id;
    }
    if (data.read_calendar_ids !== undefined) {
      if (!Array.isArray(data.read_calendar_ids) || data.read_calendar_ids.length > 25 || !data.read_calendar_ids.every(idOk)) throw new CalendarError(400, "invalid-argument", "read_calendar_ids must be a list of up to 25 calendar ids.");
      patch.read_calendar_ids = data.read_calendar_ids;
    }
    await patchConnection(conn.id, patch);
    let summary = null;
    if (enabled && OAUTH_PROVIDERS.has(provider) && (patch.write_calendar_id !== undefined || patch.read_calendar_ids !== undefined)) {
      try { summary = await syncConnection(conn.id); } catch (err) { log(`[calendar] sync after settings change failed: ${err.message}`); }
    }
    return { success: true, connection: publicView({ ...conn, ...patch }), summary };
  }

  async function syncNow({ uid, accountId, provider = null }) {
    if (!enabled) throw off();
    const { rows } = await pool.query("SELECT id, provider FROM calendar_connections WHERE uid = $1 AND sub_account_id = $2", [uid, accountId]);
    const results = {};
    for (const c of rows) {
      if (provider && c.provider !== provider) continue;
      try { results[c.provider] = await syncConnection(c.id); } catch (err) { results[c.provider] = { error: err.message }; }
    }
    return { success: true, results };
  }

  async function disconnect({ uid, accountId, provider }) {
    if (!ALL_PROVIDERS.has(provider)) throw new CalendarError(400, "invalid-argument", 'provider must be "google", "outlook", "calcom" or "calendly".');
    const conn = await loadConnection(connectionId(uid, accountId, provider));
    if (!conn) return { success: true, provider, alreadyDisconnected: true };
    if (provider === "google" && conn.refresh_token_enc && box.configured) {
      try {
        await fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(box.open(conn.refresh_token_enc))}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" } });
      } catch (err) {
        log(`[calendar] could not revoke Google token, deleting anyway: ${err.message}`);
      }
    }
    await pool.query("DELETE FROM calendar_connections WHERE id = $1", [conn.id]);
    return { success: true, provider };
  }

  /** Worker: every 15 minutes, every healthy connection (three at a time). */
  async function sweep() {
    if (!enabled) return { synced: 0 };
    const { rows } = await pool.query("SELECT id FROM calendar_connections WHERE status IN ('connected', 'error') ORDER BY last_synced_at NULLS FIRST LIMIT 500");
    const queue = rows.map((r) => r.id);
    let synced = 0;
    const work = async () => {
      while (queue.length) {
        const id = queue.shift();
        try { await syncConnection(id); synced += 1; } catch (err) { log(`[calendar] scheduled sync failed for ${id}: ${err.message}`); }
      }
    };
    await Promise.all([work(), work(), work()]);
    return { synced };
  }

  return {
    enabled, configured, box, pushHandler, drainPushQueue, pushNow, liveBusy, sweep, syncConnection, applyExternalEvent, getAccessToken,
    startOAuth, oauthCallback, connectApiKey, listConnections, listProviderCalendars, updateSettings, syncNow, disconnect, loadConnection,
  };
}
