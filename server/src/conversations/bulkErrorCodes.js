/**
 * "Undelivered by reason" for bulk SMS / WhatsApp: the recipients that failed to send (status failed) or were reported
 * undelivered (delivery_status undelivered), grouped by the provider's error code (delivery_error_code; Twilio 30003,
 * 30005, 30006, 30007, 21610, ...), with a plain-English meaning (smsErrorCodes.js).
 *
 *   GET /accounts/:a/messaging/bulk/:id/error-codes                     the job: { total, sent, problems, codes: [{ code,
 *                                                                        meaning, count, failed, undelivered, pct }] }
 *   GET /accounts/:a/messaging/bulk/:id/error-codes/:code/recipients    the numbers with that code ("none": no code),
 *       ?after=<id>                                                     100 a page by id: { recipients, next }
 *   GET /accounts/:a/messaging/bulk/:id/error-codes/:code/export.csv    the same, every row, streamed (Name, Phone, ...)
 *   GET /accounts/:a/messaging/delivery/error-codes?days=30&channel=sms the sub-account over the last N days (1-90), for
 *                                                                        the opt-out / delivery dashboard
 *
 * Built for 170k-recipient jobs: everything reads the partial indexes of 999zzw_bulk_error_codes.sql (problem rows only),
 * pages by id (keyset, never OFFSET) and the CSV is written in chunks as it streams. `pct` is the share of the problem
 * rows; the job / period totals give the other bases.
 */
import { Readable } from "node:stream";
import { errorMeaning } from "./smsErrorCodes.js";

const PROBLEM = "parent_collection = 'BulkAction' AND (status = 'failed' OR delivery_status = 'undelivered')";
const CODE = "coalesce(delivery_error_code, '')";
const PAGE = 100;
const CSV_CHUNK = 2000;
const CHANNELS = ["sms", "whatsapp"];

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const iso = (v) => (v ? new Date(v).toISOString() : null);
/** "none" (no code reported) <-> ""; anything else must look like a provider code. */
const codeParam = (raw) => {
  const c = String(raw ?? "");
  if (c === "none") return "";
  return /^[A-Za-z0-9_.-]{1,40}$/.test(c) ? c : null;
};
const codeOut = (c) => (c ? c : null);

function codesView(rows) {
  const problems = rows.reduce((n, r) => n + r.count, 0);
  return {
    problems,
    codes: rows
      .map((r) => ({ code: codeOut(r.code), meaning: errorMeaning(r.code), count: r.count, failed: r.failed, undelivered: r.undelivered, pct: pct(r.count, problems) }))
      .sort((a, b) => b.count - a.count || String(a.code ?? "~").localeCompare(String(b.code ?? "~"))),
  };
}

/** A CSV cell; a value a spreadsheet would run as a formula gets a leading apostrophe (a phone number like +1555... stays). */
function cell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^\+[\d ()-]+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function bulkErrorCodeRoutes(api, { pool, HttpError, guard }) {
  const need = (cond, status, code, message) => { if (!cond) throw new HttpError(status, code, message); };
  async function jobOf(req) {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const job = (await pool.query("SELECT id, type, total, stats FROM jobs WHERE id = $1 AND sub_account_id = $2", [req.params.id, ctx.accountId])).rows[0];
    need(job, 404, "not-found", "This bulk action no longer exists.");
    return { ctx, job };
  }
  const recipientsPage = (accountId, jobId, code, after, limit) => pool.query(
    `SELECT id, contact_id, contact_name, phone, channel, status, delivery_status, delivery_error_code, error, sent_at, updated_at
       FROM campaign_recipients
      WHERE campaign_id = $1 AND ${CODE} = $2 AND ${PROBLEM} AND sub_account_id = $3 ${after ? "AND id > $5" : ""}
      ORDER BY id LIMIT $4`,
    after ? [jobId, code, accountId, limit, after] : [jobId, code, accountId, limit],
  );

  api.get("/accounts/:accountId/messaging/bulk/:id/error-codes", async (req) => {
    const { ctx, job } = await jobOf(req);
    const { rows } = await pool.query(
      `SELECT ${CODE} AS code, count(*)::int AS count, count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status <> 'failed')::int AS undelivered
         FROM campaign_recipients WHERE campaign_id = $1 AND ${PROBLEM} AND sub_account_id = $2 GROUP BY 1`,
      [job.id, ctx.accountId],
    );
    const s = job.stats || {};
    return { job_id: job.id, total: Number(job.total) || 0, sent: Number(s.sent) || 0, ...codesView(rows) };
  });

  api.get("/accounts/:accountId/messaging/bulk/:id/error-codes/:code/recipients", async (req) => {
    const { ctx, job } = await jobOf(req);
    const code = codeParam(req.params.code);
    need(code !== null, 400, "invalid-argument", "Unknown error code.");
    const after = req.query?.after ? String(req.query.after).slice(0, 100) : null;
    const { rows } = await recipientsPage(ctx.accountId, job.id, code, after, PAGE + 1);
    const page = rows.slice(0, PAGE);
    return {
      code: codeOut(code), meaning: errorMeaning(code),
      recipients: page.map((r) => ({
        id: r.id, contact_id: r.contact_id, contact_name: r.contact_name || "", phone: r.phone || "", channel: r.channel,
        outcome: r.status === "failed" ? "failed" : "undelivered", error: r.error || null, sent_at: iso(r.sent_at), at: iso(r.updated_at),
      })),
      next: rows.length > PAGE ? page[page.length - 1].id : null,
    };
  });

  api.get("/accounts/:accountId/messaging/bulk/:id/error-codes/:code/export.csv", async (req, reply) => {
    const { ctx, job } = await jobOf(req);
    const code = codeParam(req.params.code);
    need(code !== null, 400, "invalid-argument", "Unknown error code.");
    const meaning = errorMeaning(code);
    async function* lines() {
      yield ["Name", "Phone", "Outcome", "Error code", "Meaning", "Sent at", "Reported at"].join(",");
      let after = null;
      for (;;) {
        const { rows } = await recipientsPage(ctx.accountId, job.id, code, after, CSV_CHUNK);
        if (!rows.length) return;
        yield `\r\n${rows.map((r) => [r.contact_name, r.phone, r.status === "failed" ? "failed" : "undelivered", code, meaning, iso(r.sent_at), iso(r.updated_at)].map(cell).join(",")).join("\r\n")}`;
        if (rows.length < CSV_CHUNK) return;
        after = rows[rows.length - 1].id;
      }
    }
    const name = `undelivered-${code || "no-code"}-${job.id}.csv`.replace(/[^\w.-]/g, "_");
    reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}"`).header("cache-control", "no-store");
    return reply.send(Readable.from(lines()));
  });

  api.get("/accounts/:accountId/messaging/delivery/error-codes", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const days = req.query?.days === undefined ? 30 : Number(req.query.days);
    need(Number.isInteger(days) && days >= 1 && days <= 90, 400, "invalid-argument", "days must be 1-90.");
    const channel = req.query?.channel ? String(req.query.channel) : "sms";
    need(channel === "all" || CHANNELS.includes(channel), 400, "invalid-argument", "channel must be sms, whatsapp or all.");
    const chans = channel === "all" ? CHANNELS : [channel];
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const [codes, jobs] = await Promise.all([
      pool.query(
        `SELECT ${CODE} AS code, count(*)::int AS count, count(*) FILTER (WHERE status = 'failed')::int AS failed,
                count(*) FILTER (WHERE status <> 'failed')::int AS undelivered
           FROM campaign_recipients WHERE sub_account_id = $1 AND created_at >= $2 AND ${PROBLEM} AND channel = ANY($3::text[]) GROUP BY 1`,
        [ctx.accountId, since, chans],
      ),
      // The bases from the jobs' counters (cheap), not by counting every recipient of the period.
      pool.query(
        `SELECT count(*)::int AS jobs, coalesce(sum(total), 0)::int AS total, coalesce(sum((stats->>'sent')::int), 0)::int AS sent,
                coalesce(sum((stats->>'delivered')::int), 0)::int AS delivered
           FROM jobs WHERE sub_account_id = $1 AND created_at >= $2 AND type = ANY($3::text[])`,
        [ctx.accountId, since, chans.map((c) => `send_${c}`)],
      ),
    ]);
    const j = jobs.rows[0];
    return { sub_account_id: ctx.accountId, days, channel, since, jobs: j.jobs, total: j.total, sent: j.sent, delivered: j.delivered, ...codesView(codes.rows) };
  });
}
