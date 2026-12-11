/**
 * The email dispatcher (worker process): sends the pending recipient rows of campaigns and bulk email at the pace
 * Amazon SES allows, the VPS replacement of campaignScheduler / bulkActionScheduler / campaignAbWinnerScheduler.
 *
 *   createEmailDispatcher({ pool, email, files, apiUrl, owner, batchSize, staleMs, log }) -> { runOnce(), drain(), start(), stop() }
 *
 * Every tick:
 *   0. scheduled text message campaigns (made before the option was removed) become drafts that say how to text people
 *   1. scheduled campaigns that are due: audience built, status "sending"; scheduled bulk email due: "in_progress"
 *   2. rows left in "sending" by a worker that died (claimed > staleMs ago): never sent again (failed, interrupted;
 *      "sent" when SES already reported about them) - marketing.interruptedPatch
 *   3. cancelled bulk email: its waiting rows are cancelled
 *   4. A/B tests whose wait is over: the winner by unique opens, the held-back rows go out with its subject
 *   5. up to batchSize due rows are claimed (pending -> sending, COMMITTED before anything is sent: at most once),
 *      then sent one by one through the email service (suppression list, pacing, 24-hour quota). Throttled / quota:
 *      back to pending, later. A parent's own bounce rate (>= 4 % after 50 sends) or spam-report rate (>= 0.3 % after
 *      1,000 sends) too high: it is paused (BREAKERS). A sub-account whose bulk email over the last 7 days is over the
 *      complaint / bounce limits (senderHealth.js): its rows go back to pending untouched and its campaigns / bulk jobs
 *      are paused, so one bad list cannot get the SES account paused.
 *   6. parents with nothing left to send are finished (campaign completed / failed, bulk job completed / with errors)
 *   7. staff notification emails (staff_notifications.email_status = 'pending', written by the workflow handler)
 *   8. form / survey staff notification emails (form_submissions.notification = 'pending', written by POST /submitForm;
 *      the only sender of them: src/events/formNotify.js sendFormNotifications)
 * The 24-hour quota used up: nothing is claimed until it frees up.
 */
import { BRAND } from "../lib/brand.js";
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { finalStatus } from "../jobs/runner.js";
import { bumpParent } from "./events.js";
import { AudienceError, ab, buildCampaignAudience, compose, loadAttachments, loadParent } from "./sending.js";
import { contactsByIds } from "./render.js";
import { emailKey, isValidEmail } from "./service.js";
import { sendFormNotifications } from "../events/formNotify.js";
import { createHealthCache } from "./senderHealth.js";
import { failureReasons } from "./failureReasons.js";

const SYSTEM = { type: "system", id: "email", name: "Email dispatcher", source: "email" };
const INTERRUPTED = "Interrupted (server restart) - not retried to avoid a duplicate message.";
const MAX_ATTEMPTS = 8;
const SMS_CAMPAIGN_NOTE = "Text messages are not sent from campaigns. To text many people, open Contacts, select them and choose Send SMS.";

/**
 * Sender-reputation breakers of one campaign / bulk email job (marketing.sendRows breaker + a complaint breaker).
 * Amazon SES reviews an account whose bounce rate passes 5 % or complaint rate passes 0.1 %, and may pause sending at
 * 10 % / 0.5 %: one list that bounces or gets reported as spam must stop before it hurts everybody's mail.
 *   bounce:    hard bounces >= 4 % of the sent emails, after 50 sent
 *   complaint: spam reports >= 0.3 % of the sent emails, after 1,000 sent (at least 3 reports)
 */
export const BREAKERS = {
  bounce: { minSent: 50, rate: 0.04 },
  complaint: { minSent: 1000, rate: 0.003 },
};
const pct = (n, d, digits) => `${((n / Math.max(1, d)) * 100).toFixed(digits)}%`;

/** -> { reason, message } when the parent must be paused, else null. kind: "Campaign" | "BulkAction". */
export function breakerVerdict({ sent = 0, hard = 0, spam = 0 } = {}, kind = "Campaign") {
  sent = Number(sent) || 0;
  hard = Number(hard) || 0;
  spam = Number(spam) || 0;
  const campaign = kind === "Campaign";
  if (sent >= BREAKERS.bounce.minSent && hard / Math.max(1, sent) >= BREAKERS.bounce.rate) {
    return {
      reason: campaign ? "high_bounce_rate_protection" : "deliverability",
      message: `${pct(hard, sent, 1)} of these emails bounced (the limit is ${(BREAKERS.bounce.rate * 100).toFixed(0)}%), so the rest was paused to protect your sender reputation. Remove the bad addresses before you send it again.`,
    };
  }
  if (sent >= BREAKERS.complaint.minSent && spam / Math.max(1, sent) >= BREAKERS.complaint.rate) {
    return {
      reason: campaign ? "high_complaint_rate_protection" : "deliverability",
      message: `${pct(spam, sent, 2)} of the people who got these emails reported them as spam (the limit is ${(BREAKERS.complaint.rate * 100).toFixed(1)}%), so the rest was paused to protect your sender reputation. Send only to people who asked for your emails, and make the unsubscribe link easy to find.`,
    };
  }
  return null;
}

const isDnd = (c) => Boolean(c?.dnd || c?.dnd_settings?.all || c?.dnd_settings?.email);

export function createEmailDispatcher({ pool, email, files = null, apiUrl = "", appUrl = process.env.APP_ORIGIN || process.env.PUBLIC_BASE_URL || "", env = process.env, owner = `e_${process.pid}_${randomBytes(3).toString("hex")}`, batchSize = 10, staleMs = 10 * 60 * 1000, healthTtlMs = 5 * 60 * 1000, log = () => {} }) {
  let stopped = false;
  let timer = null;
  let running = null;
  let listener = null;
  const tx = (fn) => withTx(pool, SYSTEM, fn);
  const health = createHealthCache(pool, { env, ttlMs: healthTtlMs });

  /* 1. due campaigns / bulk jobs */
  async function startDue() {
    await pool.query("UPDATE campaigns SET status = 'draft', last_error = $1, updated_at = now() WHERE status = 'scheduled' AND type = 'sms'", [SMS_CAMPAIGN_NOTE]);
    const { rows: due } = await pool.query("SELECT id FROM campaigns WHERE status = 'scheduled' AND type = 'email' AND scheduled_at <= now() ORDER BY scheduled_at LIMIT 5");
    for (const { id } of due) {
      await tx(async (db) => {
        const c = (await db.query("SELECT * FROM campaigns WHERE id = $1 AND status = 'scheduled' FOR UPDATE SKIP LOCKED", [id])).rows[0];
        if (!c) return;
        if (!c.sender?.uid && !c.owner_uid) {
          await db.query("UPDATE campaigns SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1", [id, "Scheduled send skipped: the campaign has no sender on record. Open it and send it manually."]);
          return;
        }
        try {
          await buildCampaignAudience(db, c);
          await db.query("UPDATE campaigns SET status = 'sending', sending_started_at = now(), sender = coalesce(sender, jsonb_build_object('uid', owner_uid)), last_error = NULL, paused_reason = NULL, updated_at = now() WHERE id = $1", [id]);
        } catch (err) {
          if (!(err instanceof AudienceError)) throw err;
          await db.query("UPDATE campaigns SET status = 'failed', last_error = $2, updated_at = now() WHERE id = $1", [id, `Scheduled send failed: ${err.message}`]);
        }
      }).catch((err) => log(`campaign ${id} not started: ${err.message}`));
    }
    await pool.query(
      `UPDATE jobs SET status = 'in_progress', started_at = coalesce(started_at, now()), updated_at = now()
        WHERE type = 'send_email' AND status = 'scheduled' AND run_after <= now() AND cancel_requested_at IS NULL`,
    );
  }

  /* 2. rows left in "sending" */
  async function settleStale() {
    const { rows } = await pool.query(
      `UPDATE campaign_recipients SET status = CASE WHEN accepted_at IS NOT NULL OR delivered OR bounced OR opened OR clicked THEN 'sent' ELSE 'failed' END,
              interrupted = NOT (accepted_at IS NOT NULL OR delivered OR bounced OR opened OR clicked),
              error = CASE WHEN accepted_at IS NOT NULL OR delivered OR bounced OR opened OR clicked THEN NULL ELSE $2 END,
              sent_at = coalesce(sent_at, accepted_at, now()), updated_at = now()
        WHERE status = 'sending' AND claimed_at < now() - make_interval(secs => $1) RETURNING *`,
      [staleMs / 1000, INTERRUPTED],
    );
    for (const r of rows) await bumpParent(pool, r, r.status === "sent" ? { sent_count: 1 } : { failed_count: 1 });
    return rows.length;
  }

  /* 3. cancelled bulk email */
  async function cancelBulk() {
    await pool.query(
      `UPDATE jobs SET status = 'cancelled', completed_at = now(), updated_at = now()
        WHERE type = 'send_email' AND cancel_requested_at IS NOT NULL AND status IN ('in_progress', 'paused', 'scheduled', 'queued')`,
    );
    await pool.query(
      `UPDATE campaign_recipients r SET status = 'cancelled', updated_at = now() FROM jobs j
        WHERE r.parent_collection = 'BulkAction' AND r.campaign_id = j.id AND j.status = 'cancelled' AND r.status = 'pending'`,
    );
  }

  /* 4. A/B winners */
  async function abWinners() {
    const { rows } = await pool.query("SELECT id FROM campaigns WHERE ab_status = 'testing' AND (ab_test ->> 'decide_at')::timestamptz <= now() LIMIT 5");
    for (const { id } of rows) {
      await tx(async (db) => {
        const c = (await db.query("SELECT * FROM campaigns WHERE id = $1 AND ab_status = 'testing' FOR UPDATE SKIP LOCKED", [id])).rows[0];
        if (!c) return;
        const { rows: st } = await db.query("SELECT variant, count(*)::int AS sent, count(*) FILTER (WHERE opened)::int AS opened FROM campaign_recipients WHERE campaign_id = $1 AND status = 'sent' AND variant IN ('A', 'B') GROUP BY variant", [id]);
        const stats = { A: { sent: 0, opened: 0 }, B: { sent: 0, opened: 0 } };
        for (const s of st) stats[s.variant] = { sent: s.sent, opened: s.opened };
        const winner = ab.pickWinner(stats);
        await db.query("UPDATE campaign_recipients SET status = 'pending', variant = $2, send_after = now(), updated_at = now() WHERE campaign_id = $1 AND status = 'held_for_winner'", [id, winner]);
        await db.query(
          `UPDATE campaigns SET ab_status = 'sending_winner', ab_test = ab_test || jsonb_build_object('winner', $2::text, 'stats', $3::jsonb, 'decided_at', now(), 'status', 'sending_winner'), updated_at = now() WHERE id = $1`,
          [id, winner, JSON.stringify(stats)],
        );
      }).catch((err) => log(`A/B winner of ${id} failed: ${err.message}`));
    }
  }

  /* 5. claim + send */
  // Round robin between sub-accounts (docs/vps/DB_SAFETY.md "Per-tenant fairness"): one agency's 100k-recipient
  // campaign no longer holds back everybody else's mail. Each claim takes an equal share of the batch from every
  // sub-account with due rows, the one served least recently first; a sub-account alone gets the whole batch.
  const DUE = `r.status = 'pending' AND r.send_after <= now() AND r.channel = 'email'
            AND ((r.parent_collection = 'Campaign' AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = r.campaign_id AND (c.status = 'sending' OR c.ab_status = 'sending_winner')))
              OR (r.parent_collection = 'BulkAction' AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = r.campaign_id AND j.status = 'in_progress' AND j.cancel_requested_at IS NULL)))`;
  const served = new Map(); // sub_account_id -> when it last got rows (this process)
  async function claim(n) {
    const { rows: accts } = await pool.query(`SELECT DISTINCT r.sub_account_id AS id FROM campaign_recipients r WHERE ${DUE} LIMIT 1000`);
    if (!accts.length) return [];
    const order = accts.map((a) => a.id).sort((a, b) => (served.get(a) || 0) - (served.get(b) || 0) || (a < b ? -1 : 1));
    const share = Math.max(1, Math.ceil(n / order.length));
    const { rows } = await pool.query(
      `WITH due AS (
         SELECT x.id FROM unnest($3::text[]) WITH ORDINALITY AS u(acc, o)
         CROSS JOIN LATERAL (
           SELECT r.id FROM campaign_recipients r WHERE r.sub_account_id = u.acc AND ${DUE}
            ORDER BY r.send_after, r.id LIMIT $4 FOR UPDATE OF r SKIP LOCKED) x
         ORDER BY u.o LIMIT $1)
       UPDATE campaign_recipients r SET status = 'sending', claimed_at = now(), claimed_by = $2, attempts = r.attempts + 1, updated_at = now()
         FROM due WHERE r.id = due.id RETURNING r.*`,
      [n, owner, order, share],
    );
    const now = Date.now();
    for (const r of rows) served.set(r.sub_account_id, now);
    if (served.size > 5000) served.clear();
    return rows;
  }

  const done = async (row, patch, counters) => {
    const sets = [];
    const values = [row.id];
    for (const [k, v] of Object.entries(patch)) sets.push(`${k} = $${values.push(k === "links" && v !== null ? JSON.stringify(v) : v)}${k === "links" ? "::jsonb" : ""}`);
    await pool.query(`UPDATE campaign_recipients SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 AND status = 'sending'`, values);
    if (counters) await bumpParent(pool, row, counters);
  };

  async function sendBatch(rows) {
    const parents = new Map();
    const caches = new Map();
    const byAccount = new Map();
    for (const r of rows) {
      const k = `${r.parent_collection}:${r.campaign_id}`;
      if (!parents.has(k)) parents.set(k, await loadParent(pool, r.parent_collection, r.campaign_id));
      if (!byAccount.has(r.sub_account_id)) byAccount.set(r.sub_account_id, new Set());
      if (r.contact_id) byAccount.get(r.sub_account_id).add(r.contact_id);
    }
    const contacts = new Map();
    for (const [acc, ids] of byAccount) for (const [id, c] of await contactsByIds(pool, acc, [...ids])) contacts.set(`${acc}:${id}`, c);
    let throttled = false;
    const unhealthy = new Map(); // parent key -> { parent, verdict }
    for (const row of rows) {
      const parent = parents.get(`${row.parent_collection}:${row.campaign_id}`);
      const contact = contacts.get(`${row.sub_account_id}:${row.contact_id}`) || null;
      if (!parent) { await done(row, { status: "failed", error: "The campaign no longer exists." }, null); continue; }
      if (throttled) { await done(row, { status: "pending", send_after: new Date(Date.now() + 60000).toISOString() }, null); continue; }
      const verdict = await health.check(row.sub_account_id);
      if (!verdict.ok) {
        // not sent, not counted: back in line as it was; the parent is paused below
        await done(row, { status: "pending", attempts: Math.max(0, (row.attempts || 1) - 1), send_after: new Date(Date.now() + 60000).toISOString() }, null);
        unhealthy.set(`${row.parent_collection}:${row.campaign_id}`, { parent, verdict });
        continue;
      }
      const problem = !contact ? "contact_deleted" : isDnd(contact) ? "unsubscribed_or_dnd_email" : !isValidEmail(emailKey(contact.email)) ? "no_valid_email" : null;
      if (problem) { await done(row, { status: "skipped", error: problem }, { skipped_count: 1 }); continue; }
      const cacheKey = parent.id;
      if (!caches.has(cacheKey)) caches.set(cacheKey, {});
      const cache = caches.get(cacheKey);
      try {
        const m = await compose(pool, parent, row, contact, { apiUrl, cache });
        const attachments = parent.attachments.length ? await loadAttachments(files, parent.attachments, cache) : [];
        const res = await email.send({
          accountId: row.sub_account_id, to: emailKey(contact.email), subject: m.subject, html: m.html, text: m.text, headers: m.headers,
          fromName: parent.fromName || parent.sender?.name || "", from: parent.fromEmail || null, category: parent.category, recipientId: row.id,
          tags: { campaign_id: parent.id }, idempotencyKey: `rcp:${row.id}`, attachments,
        });
        await done(row, { status: "sent", provider: res.provider, provider_message_id: res.id, sent_at: new Date().toISOString(), links: m.links, subject: m.subject, email: emailKey(contact.email), error: null, email_account: res.account || "platform" }, { sent_count: 1 });
      } catch (err) {
        if (err.suppressed) { await done(row, { status: "skipped", error: "suppressed" }, { skipped_count: 1 }); continue; }
        if (err.missing) { await done(row, { status: "pending", send_after: new Date(Date.now() + 60000).toISOString() }, null); await pause(parent, "attachment", err.message); continue; }
        if (err.retryable && !err.uncertain && row.attempts < MAX_ATTEMPTS) {
          throttled = true;
          const wait = err.quota || err.paused ? 15 * 60000 : Math.min(15 * 60000, 2 ** row.attempts * 5000);
          await done(row, { status: "pending", send_after: new Date(Date.now() + wait).toISOString(), error: String(err.message).slice(0, 300) }, null);
          continue;
        }
        await done(row, { status: "failed", interrupted: Boolean(err.uncertain || err.interrupted), error: String(err.message || "Send failed").slice(0, 300), sent_at: new Date().toISOString() }, { failed_count: 1 });
      }
    }
    for (const { parent, verdict } of unhealthy.values()) {
      await pause(parent, parent.kind === "Campaign" ? `account_${verdict.reason}` : "deliverability", verdict.message);
      log(`email: sub-account ${parent.accountId} bulk email paused (${verdict.reason}: ${verdict.complained} complaints, ${verdict.hardBounced} hard bounces of ${verdict.sent} sent)`);
    }
    return [...parents.values()].filter(Boolean);
  }

  async function pause(parent, reason, message) {
    if (parent.kind === "Campaign") await pool.query("UPDATE campaigns SET status = 'paused', paused_reason = $2, last_error = $3, updated_at = now() WHERE id = $1 AND status = 'sending'", [parent.id, reason, message]);
    else await pool.query("UPDATE jobs SET status = 'paused', params = params || jsonb_build_object('paused_reason', $2::text), last_error = $3, updated_at = now() WHERE id = $1 AND status = 'in_progress'", [parent.id, reason, message]);
  }

  /** The parent's own bounce and spam-report rates (BREAKERS). */
  async function breaker(parent) {
    let counts;
    if (parent.kind === "Campaign") {
      const c = (await pool.query("SELECT sent_count, hard_bounce_count, spam_count FROM campaigns WHERE id = $1", [parent.id])).rows[0] || {};
      counts = { sent: c.sent_count, hard: c.hard_bounce_count, spam: c.spam_count };
    } else {
      const s = (await pool.query("SELECT stats FROM jobs WHERE id = $1", [parent.id])).rows[0]?.stats || {};
      counts = { sent: s.sent, hard: s.hard_bounced, spam: s.spam };
    }
    const stop = breakerVerdict(counts, parent.kind);
    if (stop) await pause(parent, stop.reason, stop.message);
  }

  /* 6. finish parents with nothing left */
  async function finishParents() {
    const left = "SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = p.id AND r.status IN ('pending', 'sending')";
    const { rows: camps } = await pool.query(`SELECT p.* FROM campaigns p WHERE (p.status = 'sending' OR p.ab_status = 'sending_winner') AND NOT EXISTS (${left})`);
    for (const c of camps) {
      const { rows: held } = await pool.query("SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 AND status = 'held_for_winner'", [c.id]);
      const sentAny = c.sent_count > 0;
      if (c.ab_status === "sending_winner") {
        await pool.query("UPDATE campaigns SET ab_status = 'done', ab_test = ab_test || '{\"status\":\"done\"}'::jsonb, last_error = NULL, updated_at = now() WHERE id = $1", [c.id]);
        continue;
      }
      const testing = c.ab_status === "sending" && held[0].n > 0 && sentAny;
      // nothing sent: the campaign says why (what stopped most people; a refusal says more than someone left out)
      const reasons = sentAny ? [] : await failureReasons(pool, c.id);
      const why = reasons.find((r) => r.status === "failed") || reasons[0] || null;
      const lastError = sentAny ? null : `No email was sent. ${why?.text || ""}`.trim().slice(0, 500);
      const info = why?.code ? { last_error_info: { text: lastError, code: why.code } } : {};
      const hours = ab.normalizeAbTest(c.ab_test)?.winner_after_hours || 4;
      await pool.query(
        `UPDATE campaigns SET status = $2, last_dispatched_at = now(), last_error = $3, updated_at = now(),
                ab_status = CASE WHEN $4 THEN 'testing' WHEN ab_status = 'sending' THEN $5 ELSE ab_status END,
                ab_test = CASE WHEN $4 THEN ab_test || jsonb_build_object('status', 'testing', 'decide_at', now() + ($6::float8 * interval '1 hour')) ELSE ab_test END,
                extra = coalesce(extra, '{}'::jsonb) || $7::jsonb
          WHERE id = $1`,
        [c.id, sentAny ? "completed" : "failed", lastError, testing, sentAny ? "done" : "failed", hours, JSON.stringify(info)],
      );
    }
    const { rows: jobs } = await pool.query(`SELECT p.* FROM jobs p WHERE p.type = 'send_email' AND p.status = 'in_progress' AND NOT EXISTS (${left})`);
    for (const j of jobs) {
      await pool.query("UPDATE jobs SET status = $2, completed_at = now(), updated_at = now() WHERE id = $1 AND status = 'in_progress'", [j.id, finalStatus(j.stats || {})]);
    }
  }

  /* 7. staff notification emails */
  async function staffEmails() {
    if (!email) return;
    const { rows } = await pool.query(
      `UPDATE staff_notifications n SET email_status = 'sending', updated_at = now() FROM (
         SELECT id FROM staff_notifications WHERE email_status = 'pending' ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED) x
        WHERE n.id = x.id RETURNING n.*`,
    );
    for (const n of rows) {
      const u = (await pool.query("SELECT email FROM users WHERE id = $1", [n.user_id])).rows[0];
      let status = "sent";
      try {
        if (!isValidEmail(u?.email || "")) status = "no_address";
        else {
          await email.send({
            accountId: n.sub_account_id, to: u.email, subject: n.title || "Notification", category: "notification", skipSuppression: true, fromName: n.sub_account_name || BRAND.name,
            text: `${n.body || ""}${n.link ? `\n\n${n.link}` : ""}`.trim() || n.title, idempotencyKey: `staff:${n.id}`,
          });
        }
      } catch (err) {
        status = err.retryable ? "pending" : "failed";
        log(`staff notification ${n.id}: ${err.message}`);
      }
      await pool.query("UPDATE staff_notifications SET email_status = $2, updated_at = now() WHERE id = $1", [n.id, status]);
      if (status === "pending") break;
    }
  }

  async function runOnce() {
    await startDue();
    await settleStale();
    await cancelBulk();
    await abWinners();
    let n = 0;
    if (email && (await email.quotaLeft()) > 0) {
      const rows = await claim(batchSize);
      n = rows.length;
      if (n) {
        const parents = await sendBatch(rows);
        for (const p of parents) await breaker(p);
      }
    }
    await finishParents();
    await staffEmails().catch((err) => log(`staff emails: ${err.message}`));
    await sendFormNotifications({ pool, email, appUrl, env, staleMs, log }).catch((err) => log(`form notifications: ${err.message}`));
    return n;
  }

  async function drain() {
    if (running) return running;
    running = (async () => {
      try {
        while (!stopped && (await runOnce()) > 0);
      } catch (err) {
        log(`email dispatcher failed: ${err.message}`);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    owner,
    runOnce,
    drain,
    claim, // claims due rows fairly (tests: test/fairness.test.js)
    async start({ connect, pollMs = 3000 } = {}) {
      if (connect) {
        try {
          listener = await connect();
          listener.on("notification", () => drain());
          listener.on("error", (err) => log(`email dispatcher LISTEN lost: ${err.message}`));
          await listener.query("LISTEN crm_email");
        } catch (err) {
          log(`email dispatcher LISTEN failed, polling only: ${err.message}`);
        }
      }
      const tick = async () => {
        await drain();
        if (!stopped) timer = setTimeout(tick, pollMs);
      };
      tick();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      if (running) await running;
      if (listener) await listener.end().catch(() => {});
    },
  };
}
