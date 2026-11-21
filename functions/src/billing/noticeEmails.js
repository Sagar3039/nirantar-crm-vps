/**
 * Copy and layout of the billing emails (backlog B12). Pure: no Firestore, no network.
 *
 * Every builder returns a spec { subject, heading, intro, rows, paras, cta, footer, bell } that render() turns into
 * { subject, html, text }; `bell` is the matching in-app entry (lib/notify.js) { title, body }.
 *
 * Branding: `ctx.brand` is the name the reader knows. Platform -> agency emails carry the platform's name; emails to
 * a sub-account (SaaS client, client wallet) carry the AGENCY's name and nothing of the platform (white-label), unless
 * the agency has no name at all. Amounts are always in the invoice / wallet currency (INR as "₹12,34,567.50").
 */
const core = require("./core");

const TZ = "Asia/Kolkata"; // the platform's billing day (billingTick, lifecycleTick and reminders run on IST)

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clip = (v, n = 300) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Minor units -> "₹12,000.00" / "$12.00" / "12.00 EUR" (Intl currency format; INR with Indian digit grouping). */
function formatMoney(minor, currency = "usd") {
  const cur = String(currency || "usd").toUpperCase();
  const amount = (Number(minor) || 0) / 100;
  try {
    return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${cur}`;
  }
}

/** Wallet micros -> money text (1 minor unit = core.MICROS_PER_CENT micros). */
const formatMicros = (micros, currency) => formatMoney(Math.round((Number(micros) || 0) / core.MICROS_PER_CENT), currency);

/** Epoch ms or ISO -> "27 Nov 2026" (IST calendar day). */
function formatDate(value) {
  const ms = typeof value === "number" ? value : Date.parse(value || "");
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ }).format(ms);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const planLabel = (acc) => (acc?.plan_kind === "saas" ? acc?.plan_name || "subscription" : core.getPlan(acc?.plan_id)?.name || "subscription");
const intervalLabel = (acc) => (acc?.interval === "yearly" ? "yearly" : "monthly");

/** What a card / UPI / mandate looks like on a receipt (never more than the last 4 digits). */
function methodLabel(pm) {
  if (!pm) return "";
  if (pm.label) return clip(pm.label, 60);
  const brand = String(pm.brand || "card").toUpperCase();
  return pm.last4 ? `${brand} •••• ${String(pm.last4).slice(-4)}` : brand;
}

/** The dunning timeline for an account whose subscription payment failed (GHL: grace, retries, lock, retention). */
function dunningParas(acc, { now, agency }) {
  const paras = [];
  if (!acc) return paras;
  const since = Number(acc.past_due_since) || null;
  if (acc.status === "past_due" && since) {
    const graceEnd = since + core.GRACE_DAYS * core.DAY;
    const windowEnd = since + core.DUNNING_WINDOW_DAYS * core.DAY;
    if (acc.next_retry_at) paras.push(`We'll try the payment again on ${formatDate(acc.next_retry_at)}.`);
    paras.push(now < graceEnd
      ? `Your account keeps full access until ${formatDate(graceEnd)}. After that it is locked until the invoice is paid.`
      : "The grace period has ended, so the account is locked until the invoice is paid.");
    paras.push(`Automatic retries stop on ${formatDate(windowEnd)}.${agency ? ` If the invoice is still unpaid then, the account stays locked and its data is deleted ${core.RETENTION_DAYS} days later.` : ""}`);
  } else if (acc.status === "unpaid") {
    paras.push("Automatic retries have ended, so the account is now locked. Pay the open invoice to restore access straight away.");
    const del = agency ? core.deletionAt(acc) : null;
    if (del) paras.push(`Unless it is paid, the account and its data will be deleted permanently on ${formatDate(del)}.`);
  } else {
    paras.push("Pay the open invoice from the billing page to keep everything running.");
  }
  return paras;
}

const accountRow = (ctx) => (ctx.accountName ? [["Account", ctx.accountName]] : []);

// ------------------------------------------------------------------ builders ----
// ctx: { brand, accountName, agency (true for platform -> agency emails), now, account, link }

/** GST rows of a paid tax invoice (billing/gst.js block): tax invoice number, GSTINs, place of supply, tax split. */
function gstRows(inv) {
  const g = inv.gst;
  if (!g?.supply) return [];
  const t = g.totals || {};
  const cur = inv.currency;
  const rows = [
    [g.supply.doc_type === "bill_of_supply" ? "Bill of supply" : "Tax invoice", inv.tax_number || ""],
    ["Seller GSTIN", g.seller?.gstin || ""],
    ["Your GSTIN", g.buyer?.gstin || ""],
    ["Place of supply", g.supply.export ? `Outside India (${g.supply.country})` : g.supply.place_of_supply?.code ? `${g.supply.place_of_supply.code}-${g.supply.place_of_supply.name}` : ""],
    ["Taxable value", formatMoney(t.taxable_minor, cur)],
  ];
  if (t.cgst_minor || t.sgst_minor) rows.push(["CGST", formatMoney(t.cgst_minor, cur)], ["SGST", formatMoney(t.sgst_minor, cur)]);
  if (t.igst_minor) rows.push(["IGST", formatMoney(t.igst_minor, cur)]);
  if (Number(inv.credit_used_minor) > 0) rows.push(["Paid from account credit", formatMoney(inv.credit_used_minor, cur)]);
  return rows;
}

function receipt(ctx, inv, { method }) {
  const amount = formatMoney(inv.total_minor ?? inv.total_cents, inv.currency);
  const rows = [
    ...accountRow(ctx),
    ["Invoice", inv.number || inv.id],
    ...gstRows(inv),
    ["Amount paid", amount],
    ["Date", formatDate(inv.paid_at)],
    ["Payment method", method || "Online payment"],
    ["For", clip(inv.description, 120)],
  ];
  if (["subscription", "saas"].includes(inv.type) && inv.period_start && inv.period_end) {
    rows.push(["Period", `${formatDate(inv.period_start)} – ${formatDate(inv.period_end)}`]);
  }
  const paras = [];
  if (inv.provider === "mock") paras.push("Payments are in test mode: this payment was simulated and no money was charged.");
  if (inv.gst?.supply && inv.tax_number) paras.push("Download the tax invoice as a PDF from Billing → Invoices.");
  return {
    subject: `Payment receipt: ${amount} (${inv.tax_number || inv.number || "invoice"})`,
    heading: "Payment received",
    intro: ctx.agency ? "Thank you, we've received your payment." : `Thank you, ${ctx.brand} has received your payment.`,
    rows, paras,
    cta: { label: "View invoices", path: ctx.link },
    footer: "Keep this email as your receipt.",
    bell: { title: `Payment received: ${amount}`, body: [clip(inv.description, 120), inv.number].filter(Boolean).join(" · ") },
  };
}

function paymentFailed(ctx, inv, acc, { autoRecharge }) {
  const amount = formatMoney(inv.total_minor ?? inv.total_cents, inv.currency);
  const reason = clip(inv.failure_message || "The payment was declined.", 200);
  if (autoRecharge) {
    const st = acc?.auto_recharge_state || {};
    const paras = [`Reason: ${reason}`];
    if (st.next_attempt_at) paras.push(`We'll try again on ${formatDate(st.next_attempt_at)}. Auto-recharge switches itself off after repeated failures.`);
    paras.push("Check your payment method, or add funds manually, so paid services keep running.");
    return {
      subject: `Wallet auto-recharge of ${amount} failed`,
      heading: "Wallet auto-recharge failed",
      intro: `We couldn't add ${amount} to your wallet automatically.`,
      rows: [...accountRow(ctx), ["Amount", amount], ["Wallet balance", acc?.wallet ? formatMicros(acc.wallet.balance_micros, acc.currency || inv.currency) : ""]].filter((r) => r[1]),
      paras,
      cta: { label: "Update payment method", path: ctx.link },
      bell: { title: `Wallet auto-recharge failed: ${amount}`, body: reason },
    };
  }
  const paras = [`Reason: ${reason}`, ...dunningParas(acc, ctx)];
  return {
    subject: `Payment failed: ${amount} for ${clip(inv.description, 60) || "your subscription"}`,
    heading: "Your payment didn't go through",
    intro: `We couldn't collect ${amount} for ${clip(inv.description, 120) || "your subscription"}.`,
    rows: [...accountRow(ctx), ["Invoice", inv.number || inv.id], ["Amount due", amount]],
    paras,
    cta: { label: "Update payment method and pay", path: ctx.link },
    bell: { title: `Payment failed: ${amount}`, body: [reason, acc?.next_retry_at ? `Next try ${formatDate(acc.next_retry_at)}` : ""].filter(Boolean).join(" · ") },
  };
}

function actionRequired(ctx, inv, acc) {
  const amount = formatMoney(inv.total_minor ?? inv.total_cents, inv.currency);
  const why = String(inv.currency || "").toLowerCase() === "inr"
    ? "Under RBI rules, automatic payments above ₹15,000 (or above the limit of your saved payment method) need your approval each time."
    : "Your bank asked you to confirm this payment (3-D Secure).";
  const paras = [why, "Open the billing page and choose Pay now to approve it. It takes a minute."];
  if (["subscription", "saas"].includes(inv.type)) paras.push(...dunningParas(acc, ctx));
  return {
    subject: `Approve your payment of ${amount}`,
    heading: "Your payment needs your approval",
    intro: `Your automatic payment of ${amount} for ${clip(inv.description, 120) || "your subscription"} is waiting for you to approve it.`,
    rows: [...accountRow(ctx), ["Invoice", inv.number || inv.id], ["Amount", amount]],
    paras,
    cta: { label: "Pay now", path: ctx.link },
    bell: { title: `Approve your payment of ${amount}`, body: why },
  };
}

function trialEnding(ctx, acc, { daysLeft, priceMinor }) {
  const when = formatDate(acc.trial_end);
  const plan = planLabel(acc);
  const hasMethod = Boolean(acc.default_payment_method_id);
  const price = Number.isSafeInteger(priceMinor) && priceMinor > 0 ? formatMoney(priceMinor, acc.currency) : null;
  const paras = [];
  if (hasMethod) {
    paras.push(`When it ends, your ${plan} plan (${intervalLabel(acc)}) starts and your saved payment method is charged${price ? ` ${price}` : ""}${Object.keys(acc.addons || {}).length ? " plus your add-ons" : ""}.`);
    paras.push("Nothing to do if you want to continue. You can change or cancel your plan from the billing page.");
  } else if (acc.plan_kind === "saas") {
    paras.push("Add a payment method before then so your subscription continues without interruption.");
  } else {
    paras.push("Add a payment method before then to keep your account. Without one, the account is locked when the trial ends.");
  }
  const left = daysLeft <= 1 ? "tomorrow" : `in ${plural(daysLeft, "day")}`;
  return {
    subject: `Your free trial ends ${left}`,
    heading: `Your free trial ends ${left}`,
    intro: `Your free trial of the ${plan} plan ends on ${when}.`,
    rows: [...accountRow(ctx), ["Plan", `${plan} (${intervalLabel(acc)})`], ["Trial ends", when], ...(price ? [["Then", `${price} / ${acc.interval === "yearly" ? "year" : "month"}`]] : [])],
    paras,
    cta: { label: hasMethod ? "Manage billing" : "Add a payment method", path: ctx.link },
    bell: { title: `Your free trial ends ${left}`, body: hasMethod ? `${plan} plan starts on ${when}.` : `Add a payment method before ${when}.` },
  };
}

function subscriptionEnded(ctx, acc, { status }) {
  const plan = planLabel(acc);
  const at = status === "trial_expired" ? acc.terminated_at : acc.canceled_at || acc.terminated_at;
  const del = ctx.agency ? core.deletionAt(acc) : null;
  const paras = [];
  if (del) {
    paras.push(`We keep your data until ${formatDate(del)}. Reactivate any time before then from the billing page to restore access; after that date the account and its data are deleted permanently.`);
  } else {
    paras.push("You can reactivate from the billing page to restore access.");
  }
  const trial = status === "trial_expired";
  return {
    subject: trial ? "Your free trial has ended" : "Your subscription has been canceled",
    heading: trial ? "Your free trial has ended" : "Your subscription has been canceled",
    intro: trial
      ? `Your free trial ended on ${formatDate(at)} without a payment method, so the account is now locked.`
      : `Your ${plan} subscription was canceled on ${formatDate(at)}, so the account is now locked.`,
    rows: [...accountRow(ctx), ["Plan", plan], ...(del ? [["Data kept until", formatDate(del)]] : [])],
    paras,
    cta: { label: "Reactivate", path: ctx.link },
    bell: { title: trial ? "Your free trial has ended" : "Your subscription was canceled", body: del ? `Data kept until ${formatDate(del)}.` : "Reactivate from the billing page." },
  };
}

function suspended(ctx, acc) {
  const disputed = String(acc.suspension_reason || "").startsWith("chargeback");
  const contact = ctx.agency ? "Reply to this email or contact support to resolve it." : `Contact ${ctx.brand} to resolve it.`;
  return {
    subject: "Your account has been suspended",
    heading: "Your account has been suspended",
    intro: disputed
      ? "Your account was suspended because a payment was disputed with your bank."
      : "Your account has been suspended.",
    rows: [...accountRow(ctx), ["Suspended on", formatDate(acc.suspended_at)]],
    paras: ["While it is suspended, you and your team cannot use the account and no further charges are attempted.", contact],
    cta: { label: "Open billing", path: ctx.link },
    bell: { title: "Your account has been suspended", body: disputed ? "A payment was disputed with the bank." : contact },
  };
}

function deletionReminder(ctx, { daysLeft, deletionAt, final, started }) {
  const when = formatDate(deletionAt);
  const subject = final ? `Final reminder: your account will be deleted on ${when}` : `Your account will be deleted on ${when}`;
  const left = Number.isFinite(daysLeft) && daysLeft > 0 ? ` (${plural(daysLeft, "day")} from now)` : "";
  return {
    subject,
    heading: final ? "Final reminder before deletion" : "Your account is scheduled for deletion",
    intro: `Your subscription has ended. We keep the data of a locked account for ${core.RETENTION_DAYS} days${started ? ", starting now" : ""}: your agency, its sub-accounts, users and data will be deleted permanently on ${when}${left}.`,
    rows: [...accountRow(ctx), ["Deletion date", when]],
    paras: [
      "To keep it, reactivate your subscription before then from the billing page.",
      "Invoices and payment records are kept for accounting, as the law requires.",
    ],
    cta: { label: "Reactivate now", path: ctx.link },
    bell: { title: subject, body: "Reactivate your subscription to keep your data." },
  };
}

function lowBalance(ctx, acc, { level }) {
  const cur = acc.currency || "usd";
  const balance = formatMicros(acc.wallet?.balance_micros, cur);
  const threshold = formatMoney(acc.wallet?.auto_recharge?.threshold_cents ?? 1000, cur);
  const empty = level >= 2;
  const paused = empty && acc.wallet?.block_on_empty !== false;
  const paras = [];
  if (paused) paras.push("Messages, calls and other paid services are paused until you add funds.");
  paras.push(acc.wallet?.auto_recharge?.enabled
    ? "Auto-recharge is on but could not keep up. Check your payment method or add funds now."
    : "Add funds, or turn on auto-recharge so paid services keep running.");
  return {
    subject: empty ? `Your wallet is empty${paused ? ": sending is paused" : ""}` : `Your wallet balance is low (${balance})`,
    heading: empty ? "Your wallet is empty" : "Your wallet balance is low",
    intro: empty ? `Your wallet balance is ${balance}.` : `Your wallet balance is ${balance}, below your alert level of ${threshold}.`,
    rows: [...accountRow(ctx), ["Balance", balance]],
    paras,
    cta: { label: "Add funds", path: ctx.link },
    footer: "Low-balance alerts are optional: turn them off under Notifications → What you're notified about.",
    bell: { title: empty ? `Wallet empty: ${balance}` : `Wallet balance low: ${balance}`, body: paused ? "Paid services are paused until you add funds." : "Add funds or turn on auto-recharge." },
  };
}

function autoRechargeDisabled(ctx, acc, { failures }) {
  const cur = acc?.currency || "usd";
  const st = acc?.auto_recharge_state || {};
  const n = Number(failures || st.failures) || 0;
  const paras = [];
  if (st.last_error) paras.push(`Last error: ${clip(st.last_error, 200)}`);
  paras.push("Update your payment method and turn auto-recharge back on, or add funds manually, so paid services keep running.");
  return {
    subject: "Wallet auto-recharge has been turned off",
    heading: "Wallet auto-recharge has been turned off",
    intro: `Auto-recharge failed ${n ? `${plural(n, "time")} in a row` : "repeatedly"}, so we switched it off to avoid more failed charges.`,
    rows: [...accountRow(ctx), ["Wallet balance", acc?.wallet ? formatMicros(acc.wallet.balance_micros, cur) : ""]].filter((r) => r[1]),
    paras,
    cta: { label: "Fix auto-recharge", path: ctx.link },
    bell: { title: "Wallet auto-recharge turned off", body: st.last_error ? clip(st.last_error, 200) : "It failed repeatedly." },
  };
}

function reconciliation(ctx, report) {
  const n = report.findings_total ?? (report.findings || []).length;
  const counts = Object.entries(report.counts || {}).sort((a, b) => b[1] - a[1]);
  return {
    subject: `Billing reconciliation ${report.date}: ${plural(n, "finding")}`,
    heading: `Billing reconciliation ${report.date}`,
    intro: `The nightly check of ${report.provider} payments against our invoices and wallets (last ${plural(report.window?.days || 0, "day")}) found ${plural(n, "issue")}.`,
    rows: counts.map(([type, c]) => [type, String(c)]),
    paras: [
      `${report.resolved || 0} invoice(s) stuck in pending were settled from the provider's final state.`,
      `Full report: Firestore document BillingReconciliation/${report.date} (ids and amounts only).`,
    ],
    cta: { label: "Open the platform console", path: ctx.link },
    bell: { title: `Billing reconciliation: ${plural(n, "finding")}`, body: counts.slice(0, 3).map(([t, c]) => `${t} ${c}`).join(" · ") },
  };
}

// ------------------------------------------------------------------- render ----
/** spec -> { subject, html, text }. `origin` is the app's public origin for the call-to-action link. */
function render(spec, { brand, origin }) {
  const url = spec.cta?.path ? `${String(origin || "").replace(/\/+$/, "")}${spec.cta.path}` : null;
  const rows = (spec.rows || []).filter((r) => r && r[1] !== undefined && r[1] !== null && r[1] !== "");
  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1f2937;line-height:1.5;font-size:14px">',
    `<p style="margin:0 0 16px;font-size:13px;color:#6b7280">${esc(brand)}</p>`,
    `<h1 style="margin:0 0 12px;font-size:20px;color:#111827">${esc(spec.heading)}</h1>`,
    `<p style="margin:0 0 16px">${esc(spec.intro)}</p>`,
    rows.length
      ? `<table role="presentation" style="border-collapse:collapse;width:100%;margin:0 0 16px">${rows.map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;color:#111827">${esc(v)}</td></tr>`).join("")}</table>`
      : "",
    ...(spec.paras || []).map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`),
    url ? `<p style="margin:20px 0"><a href="${esc(url)}" style="display:inline-block;background:#111827;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(spec.cta.label)}</a></p>` : "",
    spec.footer ? `<p style="margin:16px 0 0;font-size:12px;color:#6b7280">${esc(spec.footer)}</p>` : "",
    "</div>",
  ].join("");
  const text = [
    brand,
    "",
    spec.heading,
    "",
    spec.intro,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(rows.length ? [""] : []),
    ...(spec.paras || []).flatMap((p) => [p, ""]),
    ...(url ? [`${spec.cta.label}: ${url}`, ""] : []),
    ...(spec.footer ? [spec.footer] : []),
  ].join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { subject: String(spec.subject).slice(0, 200), html, text };
}

module.exports = {
  formatMoney, formatMicros, formatDate, methodLabel, render,
  builders: { receipt, paymentFailed, actionRequired, trialEnding, subscriptionEnded, suspended, deletionReminder, lowBalance, autoRechargeDisabled, reconciliation },
};
