/**
 * The daily Payments job (port of payments.scheduledTick): recurring invoices, reminders, estimate expiry, overdue
 * workflow events, subscription renewals (manual provider: an invoice per period sent to the customer).
 * Every step re-checks its row under FOR UPDATE, so two overlapping runs never send twice.
 */
import { engine } from "../workflows/engine.js";
import { newId } from "../lib/ids.js";
import { DAY, nthPeriod, reminderDue, docTotals } from "./model.js";

const iso = (ms) => new Date(ms).toISOString();
const strip = ({ id: _id, ...r }) => r;
const tokenOf = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** "YYYY-MM-DD" in a time zone (the sub-account's calendar date); UTC when unknown. */
export function localDay(ms, timeZone) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms)); } catch { return iso(ms).slice(0, 10); }
}

/** One due recurring template -> its next invoice (deterministic id <template>_c<n>), then sent. */
async function generateOne(svc, templateId, nowMs) {
  const made = await svc.tx(async (db) => {
    const tpl = await svc.getDocTx(db, "invoice", templateId);
    if (!tpl || !tpl.recurring_active || !tpl.recurring || tpl.status !== "recurring" || !tpl.recurring_next_at || Date.parse(tpl.recurring_next_at) > nowMs) return null;
    const r = tpl.recurring;
    const cycles = (tpl.recurring_cycles || 0) + 1;
    const childId = `${templateId}_c${cycles}`;
    const existing = await svc.getDocTx(db, "invoice", childId);
    const runAt = Date.parse(tpl.recurring_next_at);
    const anchor = Date.parse(`${r.start_date}T00:00:00Z`);
    const nextAt = nthPeriod(anchor, r.interval, r.interval_count, cycles);
    const ended = r.end_date && iso(nextAt).slice(0, 10) > r.end_date;
    let number = existing?.number || null;
    if (!existing) {
      number = tpl.gst ? null : await svc.reserveNumber(db, tpl.account_id, "invoice");
      await svc.writeDoc(db, "invoice", childId, {
        ...strip(tpl), status: "draft", number, public_token: tokenOf(), parent_id: tpl.id,
        due_date: iso(runAt + r.due_in_days * DAY).slice(0, 10), issue_date: iso(runAt).slice(0, 10), created_at: iso(nowMs), reminders_sent: [],
        recurring: null, recurring_active: false, recurring_next_at: null, recurring_cycles: null, last_generated_id: null, last_generated_at: null,
        ...(tpl.recurring_cycles > 0 && tpl.coupon_id ? { coupon_id: null, coupon_code: null, ...docTotals(tpl, { coupon: null }) } : {}),
      });
    }
    await svc.writeDoc(db, "invoice", templateId, { ...tpl, recurring_cycles: cycles, recurring_next_at: iso(nextAt), recurring_active: !ended, last_generated_id: childId, last_generated_at: iso(nowMs) });
    return { accountId: tpl.account_id, channels: r.channels, invoiceId: childId, number };
  });
  if (!made) return null;
  let delivery = null;
  try { delivery = await svc.invoiceAction(made.accountId, made.invoiceId, "send", { channels: made.channels }); } catch (err) { delivery = { error: err.message }; }
  return { template: templateId, invoice: made.invoiceId, number: made.number || delivery?.number || null, delivery };
}

/** Subscription renewal with the manual provider: the period's invoice is created and sent; the period moves on. */
async function renewOne(svc, subId, nowMs) {
  const made = await svc.tx(async (db) => {
    const s = await svc.getDocTx(db, "subscription", subId);
    if (!s || !["active", "trialing", "past_due"].includes(s.status) || !s.next_billing_at || Date.parse(s.next_billing_at) > nowMs) return null;
    if (s.cancel_at_period_end) {
      await svc.writeDoc(db, "subscription", subId, { ...s, status: "canceled", canceled_at: iso(nowMs), ended_at: iso(nowMs), cancel_at_period_end: false });
      return { canceled: true };
    }
    if (s.mode && s.mode !== "manual") return null; // a provider-managed subscription renews at the provider
    const cycle = (s.cycles || 0) + 1;
    const start = Date.parse(s.next_billing_at);
    const end = nthPeriod(Date.parse(s.anchor_at || s.next_billing_at), s.interval, s.interval_count, cycle);
    const invId = `${subId}_r${cycle}`;
    const existing = await svc.getDocTx(db, "invoice", invId);
    if (!existing) {
      const settings = await svc.getSettings(s.account_id, db);
      const issue = iso(start).slice(0, 10);
      await svc.writeDoc(db, "invoice", invId, {
        account_id: s.account_id, customer_name: s.customer_name || s.customer_email || "Customer", customer_email: s.customer_email || "", customer_phone: s.customer_phone || "",
        contact_id: s.contact_id || null, title: s.product_name || "Subscription", items: [{ name: s.product_name || "Subscription", qty: 1, unit_cents: s.price_cents, product_id: s.product_id || null }],
        discount_percent: 0, tax_rate_id: null, tax_name: "", tax_percent: 0, subtotal_cents: s.price_cents, discount_cents: 0, coupon_discount_cents: 0, tax_cents: 0, total_cents: s.price_cents,
        gst: null, notes: "", currency: s.currency || settings.currency, issue_date: issue, due_date: iso(start + Math.min(Number(settings.payment_terms_days) || 7, 365) * DAY).slice(0, 10),
        status: "draft", number: await svc.reserveNumber(db, s.account_id, "invoice"), public_token: tokenOf(), reminders_sent: [], subscription_id: subId, created_at: iso(nowMs),
      });
    }
    await svc.writeDoc(db, "subscription", subId, { ...s, status: "active", cycles: cycle, current_period_start: iso(start), current_period_end: iso(end), next_billing_at: iso(end), last_invoice_id: invId });
    return { accountId: s.account_id, invoiceId: invId, channels: s.channels || { email: true, sms: false } };
  });
  if (!made || made.canceled) return made;
  let delivery = null;
  try { delivery = await svc.invoiceAction(made.accountId, made.invoiceId, "send", { channels: made.channels }); } catch (err) { delivery = { error: err.message }; }
  return { subscription: subId, invoice: made.invoiceId, delivery };
}

/** Reminders for sent invoices on the account's offsets (only the most recent missed offset). */
async function remindOne(svc, pool, inv, settings, nowMs) {
  const due = reminderDue(inv, settings.reminders.offsets, nowMs);
  if (!due) return null;
  const claimed = await svc.tx(async (db) => {
    const cur = await svc.getDocTx(db, "invoice", inv.id);
    if (!cur || cur.status !== "sent" || cur.reminders_paused || (cur.reminders_sent || []).includes(due.offset)) return null;
    const next = { ...cur, reminders_sent: [...new Set([...(cur.reminders_sent || []), due.offset, ...due.skipped])], last_reminder_at: iso(nowMs) };
    await svc.writeDoc(db, "invoice", inv.id, next);
    return next;
  });
  if (!claimed) return null;
  const delivery = await svc.deliver(inv.account_id, { kind: "invoice", doc: claimed, channels: settings.reminders.channels, reminder: due.offset });
  return { invoice: inv.id, offset: due.offset, email: delivery.email?.ok || false, sms: delivery.sms?.ok || false };
}

/**
 * The whole daily run. svc: createPaymentsService(...). -> counts.
 * invoice_overdue: once per invoice and due date, keyed `invoice_overdue:<id>:<due>` (crm_workflow_event dedupes the enrolment).
 */
export async function paymentsSweep(pool, svc, { now = Date.now(), limit = 2000, log = () => {} } = {}) {
  const out = { recurring: 0, renewals: 0, reminders: 0, expired_estimates: 0, overdue_events: 0, errors: 0 };
  const guard = async (fn) => { try { return await fn(); } catch (err) { out.errors++; log(`[payments] ${err.message}`); return null; } };

  const rec = await pool.query("SELECT id FROM pay_invoices WHERE recurring_next_at <= to_timestamp($1 / 1000.0) ORDER BY recurring_next_at LIMIT $2", [now, limit]);
  for (const r of rec.rows) if (await guard(() => generateOne(svc, r.id, now))) out.recurring++;

  const subs = await pool.query("SELECT id FROM pay_subscriptions WHERE status IN ('active', 'trialing', 'past_due') AND next_billing_at <= to_timestamp($1 / 1000.0) ORDER BY next_billing_at LIMIT $2", [now, limit]);
  for (const r of subs.rows) if (await guard(() => renewOne(svc, r.id, now))) out.renewals++;

  const sent = await pool.query(
    "SELECT i.id, i.sub_account_id, i.doc, s.timezone FROM pay_invoices i LEFT JOIN sub_accounts s ON s.id = i.sub_account_id WHERE i.status IN ('sent', 'partially_paid') AND i.due_date IS NOT NULL ORDER BY i.due_date LIMIT $1",
    [limit * 5],
  );
  const settingsCache = new Map();
  for (const r of sent.rows) {
    const inv = { ...r.doc, id: r.id };
    if (!settingsCache.has(r.sub_account_id)) settingsCache.set(r.sub_account_id, await svc.getSettings(r.sub_account_id));
    const s = settingsCache.get(r.sub_account_id);
    if (inv.status === "sent" && !inv.reminders_paused && s.reminders.enabled && s.reminders.offsets.length) {
      if (await guard(() => remindOne(svc, pool, inv, s, now))) out.reminders++;
    }
    const today = localDay(now, r.timezone);
    const ev = engine.overdueInvoiceEvent(r.id, inv, today);
    if (ev && inv.overdue_event_for !== inv.due_date) {
      await guard(() => svc.tx(async (db) => {
        const cur = await svc.getDocTx(db, "invoice", r.id);
        if (!cur || cur.overdue_event_for === cur.due_date || !engine.overdueInvoiceEvent(r.id, cur, today)) return;
        await db.query("SELECT crm_workflow_event($1, $2, $3, $4, $5, $6, $7)", [
          ev.subAccountId, ev.type, ev.contactId, ev.payload, { collection: "PayInvoice", id: r.id }, `invoice_overdue:${r.id}:${cur.due_date}`, ev.contactEmail,
        ]);
        await svc.writeDoc(db, "invoice", r.id, { ...cur, overdue_event_for: cur.due_date, overdue_at: iso(now) });
        out.overdue_events++;
      }));
    }
  }

  const ests = await pool.query("SELECT id, doc FROM pay_estimates WHERE status = 'sent' AND doc->>'expires_on' < $1 LIMIT $2", [iso(now).slice(0, 10), limit]);
  for (const r of ests.rows) {
    const ok = await guard(() => svc.tx(async (db) => {
      const cur = await svc.getDocTx(db, "estimate", r.id);
      if (!cur || cur.status !== "sent") return false;
      await svc.writeDoc(db, "estimate", r.id, { ...cur, status: "expired", expired_at: iso(now) });
      return true;
    }));
    if (ok) out.expired_estimates++;
  }
  return out;
}

export { newId };
