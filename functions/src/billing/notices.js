/**
 * Billing emails + bell notifications (backlog B12). Reacts to what the billing engine already writes; never calls
 * the engine and never moves money.
 *
 *   Source (Firestore trigger / job, see billingJobs.js)          Notice              Audience
 *   BillingInvoice -> paid (amount > 0)                           receipt             payer
 *   BillingInvoice -> attempt failed, automatic attempt           payment_failed      payer (dunning timeline / next auto-recharge try)
 *   BillingInvoice -> requires_action, automatic attempt          action_required     payer (INR 15,000 mandate rule, 3-D Secure)
 *   billingNoticeTick (daily): trialing, trial_end in 7 / 3 / 1 d trial_ending        payer
 *   BillingAccount status -> canceled / trial_expired / suspended subscription_ended / suspended
 *   BillingAccount plan or interval changed while in use           plan_changed        payer
 *   BillingEvent agency.retention_started / agency.deletion_reminder (lifecycle.js rows, 60 / 30 / 5 days)
 *                                                                 deletion_scheduled / deletion_final   agency owners
 *   BillingAccount wallet balance crosses below the alert level / to <= 0
 *                                                                 low_balance (non-essential, opt-out)  payer (+ agency owners' bell for a client wallet)
 *   BillingEvent wallet.auto_recharge_disabled                    auto_recharge_disabled                payer (+ agency owners' bell for a client wallet)
 *   billingReconcile with findings (reconcile.js)                 reconciliation      platform admins
 *
 * Payer: an agency account (agency_<id>) -> the agency owners (+ the account's billing e-mail); a sub-account
 * (sub_<id>: SaaS client, client wallet) -> its admins (+ billing e-mail), else the agency owners. Sub-account e-mails
 * are white-labelled: the agency's name and logo, sent through the agency's own e-mail account when it has one that
 * works, else the platform sender under the agency's name (also when the agency's account refuses the e-mail).
 *
 * Exactly once: each notice has a deterministic id; BillingNotice/{id} is claimed in a transaction before anything is
 * sent and marked done after (a redelivered trigger finds it done). The bell entries use the same id, so they are
 * idempotent too. The record holds ids, kind and counts only: no address, name or amount (nothing personal is
 * stored or logged).
 *
 * E-mail is best effort and never blocks or throws: without a platform sender the bell is still written and the e-mail
 * step is skipped with one log line.
 */
const core = require("./core");
const { builders, render, methodLabel } = require("./noticeEmails");
const { agencyBrand, platformBrand: platformLook } = require("../lib/emailLayout");
const { scrubAddresses } = require("../lib/transactionalEmail");

const COLL = "BillingNotice";
const PAID = ["paid", "refunded", "partially_refunded"];
const LEASE_MS = 2 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const TRIAL_REMINDER_DAYS = [1, 3, 7]; // ascending: the smallest bucket that still covers the days left
const LOW_BALANCE_COOLDOWN_MS = core.DAY;
const PLATFORM_ROLES = ["platform_admin", "platformAdmin"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Per notice kind: essential ones ignore e-mail opt-outs; `bell` is the Notification type (lib/notify.js). */
const KINDS = {
  receipt: { essential: true, bell: "payment_received" },
  payment_failed: { essential: true, bell: "payment_failed" },
  action_required: { essential: true, bell: "payment_action_required" },
  trial_ending: { essential: true, bell: "subscription_trial_ending" },
  plan_changed: { essential: true, bell: "subscription_plan_changed" },
  subscription_ended: { essential: true, bell: "subscription_canceled" },
  suspended: { essential: true, bell: "subscription_suspended" },
  deletion_scheduled: { essential: true, bell: "account_deletion" },
  deletion_final: { essential: true, bell: "account_deletion" },
  low_balance: { essential: false, bell: "payment_wallet_low", pref: "low_balance" },
  auto_recharge_disabled: { essential: true, bell: "payment_auto_recharge_disabled" },
  reconciliation: { essential: true, bell: "payment_reconciliation" },
};

/** The plan or the billing interval changed on an account that is in use (not a first choice, not a lock or an end). */
function planMoved(before, after) {
  const inUse = (a) => ["active", "trialing"].includes(a?.status);
  if (!inUse(before) || !inUse(after)) return false;
  const id = (a) => a.plan_id || a.plan_name || "";
  if (!id(before) || !id(after)) return false;
  return id(before) !== id(after) || Boolean(before.interval && after.interval && before.interval !== after.interval);
}

const dueOf = (inv) => inv?.total_minor ?? inv?.total_cents ?? 0;
const toMs = (v) => (typeof v === "number" ? v : v ? Date.parse(v) || null : null);
const docId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 400);
/** Error text without any e-mail address in it (provider / validation errors can quote one). */
const scrub = scrubAddresses;

function createBillingNotices({
  db,
  clock = () => Date.now(),
  notifier = require("../lib/notify").createNotifier(db),
  send = (message) => require("../email").sendEmailInternal(message),
  platformSettings = () => require("../email").platformEmailSettings(),
  // Can the agency send with its own e-mail account? (lib/emailSender decides which account carries an e-mail)
  agencyAccountReady = async (key) => {
    const s = await require("../lib/emailSender").resolveSender(key);
    return Boolean(s?.ready) && s.account === "customer";
  },
  appOrigin = () => require("../lib/appUrls").appOrigin(),
  platformBrand = () => platformLook().name,
  logger = require("firebase-functions/logger"),
  lowBalanceCooldownMs = LOW_BALANCE_COOLDOWN_MS,
} = {}) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();

  async function getDoc(coll, id) {
    if (!id) return null;
    const s = await col(coll).doc(String(id)).get();
    return s.exists ? { id: String(id), ...s.data() } : null;
  }

  // ----------------------------------------------------------------- audience ----
  /** Who hears about an account's billing, and under which brand. Null for an unknown key. */
  async function audienceFor(accountKey, account = undefined) {
    const key = String(accountKey || "");
    const acc = account === undefined ? await getDoc("BillingAccount", key) : account;
    if (key.startsWith("agency_")) {
      const agencyId = acc?.agency_id || acc?.owner_id || key.slice("agency_".length);
      const agency = await getDoc("Agency", agencyId);
      return {
        key, scope: "agency", agency: true, whiteLabel: false, account: acc, agencyId, subId: null,
        brand: platformBrand(), look: { name: platformBrand() }, accountName: String(agency?.name || acc?.billing_details?.name || "").slice(0, 120),
        people: await notifier.agencyOwners(agencyId), agencyOwners: [], billingEmail: acc?.billing_details?.email || null,
        link: "/settings?tab=billing", agencyLink: null,
      };
    }
    if (key.startsWith("sub_")) {
      const subId = acc?.owner_id || key.slice("sub_".length);
      const sub = await getDoc("SubAccount", subId);
      const agencyId = acc?.agency_id || sub?.agency_id || null;
      const agency = agencyId ? await getDoc("Agency", agencyId) : null;
      const admins = await notifier.subAccountAdmins(subId, sub);
      const owners = agencyId ? await notifier.agencyOwners(agencyId) : [];
      const agencyName = String(agency?.name || "").trim();
      return {
        key, scope: "subaccount", agency: false, whiteLabel: true, account: acc, agencyId, subId,
        // White-label: the agency's name; the platform's only when the agency has none.
        brand: agencyName || platformBrand(),
        look: agencyName ? agencyBrand(agency) : { name: platformBrand() },
        accountName: String(sub?.name || acc?.billing_details?.name || "").slice(0, 120),
        people: admins.length ? admins : owners, agencyOwners: owners, billingEmail: acc?.billing_details?.email || null,
        link: `/account/${subId}/settings-account?tab=billing`,
        agencyLink: acc?.plan_kind === "saas" ? "/reselling" : `/account/${subId}/settings-account?tab=billing`,
      };
    }
    return null;
  }

  async function platformAdmins() {
    try {
      const snap = await col("Users").where("role", "in", PLATFORM_ROLES).limit(50).get();
      return snap.docs.map((d) => ({ uid: d.id, ...d.data() })).filter((u) => (u.status || "active") === "active");
    } catch (err) {
      logger.warn("[billingNotices] platform admins not loaded:", err?.message);
      return [];
    }
  }

  /** E-mail addresses for a notice (deduped). Non-essential notices honour each person's opt-out switches. */
  function emailRecipients(aud, kind) {
    const k = KINDS[kind];
    const out = new Set();
    let optedOut = 0;
    for (const p of aud.people || []) {
      const e = String(p?.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(e)) continue;
      const prefs = p.notifications || {};
      if (!k.essential && (prefs.email === false || (k.pref && prefs[k.pref] === false))) {
        optedOut++;
        continue;
      }
      out.add(e);
    }
    // The account's billing contact has no switches of its own: essential notices only.
    const billing = String(aud.billingEmail || "").trim().toLowerCase();
    if (k.essential && EMAIL_RE.test(billing)) out.add(billing);
    return { to: [...out], optedOut };
  }

  /** How the e-mail goes out: the agency's own sender (white-label), else the platform's, else nothing. */
  async function emailRoute(aud) {
    if (aud.whiteLabel && aud.agencyId) {
      const key = `agency_default:${aud.agencyId}`; // lib/guard agencyDefaultKey: the agency's own Email Settings
      const own = await Promise.resolve().then(() => agencyAccountReady(key)).catch(() => false);
      if (own) return { via: "agency", options: { subAccountId: key, senderName: aud.brand } };
    }
    return platformRoute(aud);
  }
  async function platformRoute(aud) {
    const p = await Promise.resolve().then(() => platformSettings()).catch(() => null);
    return p ? { via: "platform", options: { platformSender: true, ...(aud.whiteLabel ? { senderName: aud.brand } : {}) } } : null;
  }

  // ------------------------------------------------------------------ deliver ----
  /**
   * Sends one notice exactly once. notice: { id, kind, aud, spec, ref, bellSkip?, agencyBell? }.
   * Returns { id, status: "done" | "duplicate" | "in_progress" | "gave_up" | "failed", bell, email }.
   */
  async function deliver(notice) {
    const id = docId(notice.id);
    const ref = col(COLL).doc(id);
    const k = KINDS[notice.kind];
    const now = clock();
    const claim = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      const cur = s.exists ? s.data() : null;
      if (cur?.status === "done") return "duplicate";
      if (cur?.status === "sending" && (cur.lease_until || 0) > now) return "in_progress";
      if ((cur?.attempts || 0) >= MAX_ATTEMPTS) return "gave_up";
      tx.set(ref, {
        kind: notice.kind, account_key: notice.aud?.key || null, agency_id: notice.aud?.agencyId || null, ref: notice.ref || null,
        status: "sending", attempts: (cur?.attempts || 0) + 1, lease_until: now + LEASE_MS,
        created_at: cur?.created_at || iso(now), last_attempt_at: iso(now),
      });
      return "claimed";
    });
    if (claim !== "claimed") return { id, status: claim };

    const result = { bell: 0, email: { via: null, sent: 0, failed: 0, skipped: null, opted_out: 0 } };
    let status = "done";
    try {
      const { aud, spec } = notice;
      // Bell: the payer's people (+ the agency owners for a client wallet), deduped by notice id per person.
      if (spec.bell && !notice.bellSkip) {
        const entry = {
          type: k.bell, title: spec.bell.title, body: spec.bell.body, link: aud.link,
          sub_account_id: aud.subId || null, sub_account_name: aud.subId ? aud.accountName : "", agency_id: aud.agencyId || null,
          record_id: notice.ref || null,
        };
        const opts = { ...(k.pref ? { pref: k.pref } : {}), email: false }; // the e-mail is sent below
        const written = await notifier.notifyMany(aud.people, entry, `bn_${id}`, opts);
        result.bell += written.length;
        if (notice.agencyBell && aud.agencyOwners?.length) {
          const others = aud.agencyOwners.filter((o) => !written.includes(o.uid));
          result.bell += (await notifier.notifyMany(others, { ...entry, link: aud.agencyLink || entry.link }, `bn_${id}`, opts)).length;
        }
      }
      // E-mail
      const { to, optedOut } = emailRecipients(aud, notice.kind);
      result.email.opted_out = optedOut;
      if (!to.length) {
        result.email.skipped = optedOut ? "opted_out" : "no_recipients";
      } else {
        const route = await emailRoute(aud);
        if (!route) {
          result.email.skipped = "no_sender";
          logger.info(`[billingNotices] ${notice.kind} e-mail skipped for ${aud.key}: no platform e-mail sender is configured (bell written).`);
        } else {
          result.email.via = route.via;
          const msg = render(spec, { brand: aud.look || aud.brand, origin: appOrigin() });
          const message = { subject: msg.subject, html: msg.html, text: msg.text, disableTracking: true, category: "billing" };
          for (const addr of to) {
            try {
              try {
                await send({ to: addr, ...message, ...route.options });
              } catch (err) {
                // The agency's account refused it (locked, out of credits, a broken key): the notice still has to arrive.
                const fallback = route.via === "agency" ? await platformRoute(aud) : null;
                if (!fallback) throw err;
                result.email.via = "platform";
                await send({ to: addr, ...message, ...fallback.options });
              }
              result.email.sent++;
            } catch (err) {
              result.email.failed++;
              logger.warn(`[billingNotices] ${notice.kind} e-mail for ${aud.key} not sent: ${scrub(err?.message)}`);
            }
          }
          if (result.email.failed && !result.email.sent) status = "failed"; // a redelivery may try again
        }
      }
    } catch (err) {
      status = "failed";
      logger.warn(`[billingNotices] ${notice.kind} ${id} failed: ${scrub(err?.message)}`);
    }
    await ref.set({
      ...(await ref.get()).data(), status, lease_until: 0, finished_at: iso(clock()),
      bell_count: result.bell, email: result.email,
    }).catch((e) => logger.warn(`[billingNotices] ${id} not recorded: ${scrub(e?.message)}`));
    return { id, status, ...result };
  }

  /** Builds the context and the spec, then delivers. Never throws. */
  async function emit(kind, { id, accountKey, account, ref, build, bellSkip = false, agencyBell = false }) {
    try {
      const existing = await col(COLL).doc(docId(id)).get();
      if (existing.exists && existing.data().status === "done") return { id: docId(id), status: "duplicate" };
      const aud = await audienceFor(accountKey, account);
      if (!aud) return { id: docId(id), status: "no_audience" };
      const ctx = { brand: aud.brand, accountName: aud.accountName, agency: aud.agency, now: clock(), link: aud.link };
      const spec = await build(ctx, aud);
      if (!spec) return { id: docId(id), status: "nothing" };
      const skipBell = typeof bellSkip === "function" ? Boolean(bellSkip(aud)) : Boolean(bellSkip);
      return await deliver({ id, kind, aud, spec, ref, bellSkip: skipBell, agencyBell: agencyBell && aud.scope === "subaccount" && aud.people !== aud.agencyOwners });
    } catch (err) {
      logger.warn(`[billingNotices] ${kind} for ${accountKey} not sent: ${scrub(err?.message)}`);
      return { id: docId(id), status: "failed" };
    }
  }

  // --------------------------------------------------------------- invoices ----
  async function paymentMethodLabel(inv, acc) {
    if (inv.payment_method) return methodLabel(inv.payment_method);
    if (inv.provider_order_id && inv.checkout_order_id && inv.provider_order_id === inv.checkout_order_id) return "Paid online";
    const pm = acc?.default_payment_method_id ? await getDoc("BillingPaymentMethod", acc.default_payment_method_id) : null;
    return pm && pm.account_key === inv.account_key ? methodLabel(pm) : "";
  }

  /** BillingInvoice/{id} written: receipt, failed automatic payment, payment waiting for approval. */
  async function onInvoiceWritten(invoiceId, before, after) {
    if (!after || !after.account_key) return [];
    const out = [];
    const attemptChanged = !before || before.attempt_key !== after.attempt_key || before.attempt_status !== after.attempt_status;

    if (after.status === "paid" && !PAID.includes(before?.status) && dueOf(after) > 0) {
      out.push(await emit("receipt", {
        id: `receipt_${invoiceId}`, accountKey: after.account_key, ref: invoiceId,
        build: async (ctx, aud) => builders.receipt(ctx, { id: invoiceId, ...after }, { method: await paymentMethodLabel(after, aud.account) }),
      }));
    }

    const automatic = after.attempt_mode === "auto";
    const autoRecharge = after.on_failed === "auto_recharge" || after.type === "wallet_topup";
    const failedNow = attemptChanged && after.attempt_status === "failed";
    // An auto-recharge that needs approval cannot be approved later (the invoice is void): it is a failed recharge.
    const rechargeNeedsAction = attemptChanged && autoRecharge && after.attempt_status === "requires_action";
    if (automatic && (failedNow || rechargeNeedsAction)) {
      out.push(await emit("payment_failed", {
        id: `failed_${invoiceId}_${after.attempt_key || after.attempt_count || 0}`, accountKey: after.account_key, ref: invoiceId,
        build: (ctx, aud) => {
          const acc = aud.account;
          // The 4th failure switches auto-recharge off: the auto_recharge_disabled notice says it instead.
          if (autoRecharge && acc && acc.wallet?.auto_recharge?.enabled === false) return null;
          return builders.paymentFailed(ctx, { id: invoiceId, ...after }, acc, { autoRecharge });
        },
        // lib/notifyEvents.js already rings the agency owners' bell for a subscription's first failure and for the
        // lock: no second entry for the same people then (the e-mail still goes).
        bellSkip: (aud) => {
          const acc = aud.account || {};
          const ownersHear = aud.scope === "agency" || aud.people === aud.agencyOwners;
          return !autoRecharge && ownersHear && (acc.status === "unpaid" || (acc.status === "past_due" && (Number(acc.attempt_count) || 0) <= 1));
        },
      }));
    }

    // Opened by an automatic attempt (not by someone pressing Pay now, which bumps checkout_count).
    const actionNow = attemptChanged && after.attempt_status === "requires_action" && after.status === "requires_action"
      && (after.checkout_count || 0) === (before?.checkout_count || 0);
    if (automatic && actionNow && !autoRecharge) {
      out.push(await emit("action_required", {
        id: `action_${invoiceId}_${after.attempt_key || after.attempt_count || 0}`, accountKey: after.account_key, ref: invoiceId,
        build: (ctx, aud) => builders.actionRequired(ctx, { id: invoiceId, ...after }, aud.account),
      }));
    }
    return out;
  }

  // --------------------------------------------------------------- accounts ----
  /** The wallet alert level, in minor units: the auto-recharge threshold the account configured (default 1000). */
  const alertLevelMinor = (acc) => {
    const n = Number(acc?.wallet?.low_balance_alert_minor ?? acc?.wallet?.auto_recharge?.threshold_cents);
    return Number.isFinite(n) && n >= 0 ? n : 1000;
  };
  /** 0 fine, 1 low, 2 empty. With auto-recharge on, "low" is the recharge's job: only "empty" alerts. */
  function walletLevel(acc, balance) {
    if (typeof balance !== "number") return 0;
    if (balance <= 0) return 2;
    if (acc?.wallet?.auto_recharge?.enabled) return 0;
    return balance < alertLevelMinor(acc) * core.MICROS_PER_CENT ? 1 : 0;
  }

  /**
   * Once per crossing (re-armed when the balance is back above the alert level), with a cooldown per level. A debit
   * that stays in a level not alerted yet (the wallet was topped up to below the alert level) alerts too.
   */
  const lowSeen = new Map(); // key -> level known to be alerted / armed (this instance; saves the state read per debit)
  async function walletMoved(key, before, after) {
    const prevLevel = walletLevel(after, before.wallet?.balance_micros);
    const nextLevel = walletLevel(after, after.wallet?.balance_micros);
    const fell = (after.wallet?.balance_micros ?? 0) < (before.wallet?.balance_micros ?? 0);
    if (prevLevel === nextLevel && !(nextLevel > 0 && fell && (lowSeen.get(key) ?? -1) < nextLevel)) return null;
    const stateRef = col(COLL).doc(docId(`state_lowbal_${key}`));
    const now = clock();
    const decision = await db.runTransaction(async (tx) => {
      const s = await tx.get(stateRef);
      const st = s.exists ? s.data() : { level: 0 };
      const cur = Number(st.level) || 0;
      if (nextLevel < prevLevel || nextLevel <= cur) {
        // Better than before (a top-up): re-arm down to this level, never alert. Or already alerted at this level.
        if (nextLevel < cur) tx.set(stateRef, { ...st, level: nextLevel, updated_at: iso(now) });
        return { seen: Math.min(cur, nextLevel) }; // the level the state is at now
      }
      const field = nextLevel === 2 ? "empty_sent_at" : "low_sent_at";
      const cooling = st[field] && now - st[field] < lowBalanceCooldownMs;
      tx.set(stateRef, { ...st, kind: "low_balance_state", account_key: key, level: nextLevel, ...(cooling ? {} : { [field]: now }), updated_at: iso(now) });
      return { seen: nextLevel, send: !cooling, level: nextLevel, at: now };
    });
    lowSeen.set(key, decision.seen);
    if (!decision.send) return null;
    return emit("low_balance", {
      id: `lowbal_${key}_${decision.level}_${decision.at}`, accountKey: key, account: { id: key, ...after }, ref: key, agencyBell: true,
      build: (ctx) => builders.lowBalance(ctx, after, { level: decision.level }),
    });
  }

  /** BillingAccount/{key} written: subscription ended / suspended, plan changed, wallet balance crossing. */
  async function onAccountWritten(key, before, after) {
    if (!after || !before) return []; // creation is not a change; a purge is not news
    const out = [];
    if (before.status !== after.status) {
      const st = after.status;
      if (st === "canceled" || st === "trial_expired") {
        out.push(await emit("subscription_ended", {
          id: `status_${key}_${st}_${after.canceled_at || after.terminated_at || "x"}`, accountKey: key, account: { id: key, ...after }, ref: key,
          build: (ctx) => builders.subscriptionEnded(ctx, after, { status: st }),
        }));
      } else if (st === "suspended") {
        out.push(await emit("suspended", {
          id: `status_${key}_suspended_${after.suspended_at || "x"}`, accountKey: key, account: { id: key, ...after }, ref: key,
          build: (ctx) => builders.suspended(ctx, after),
        }));
      }
    }
    if (planMoved(before, after)) {
      const from = `${before.plan_id || before.plan_name || ""}_${before.interval || ""}`;
      out.push(await emit("plan_changed", {
        id: `plan_${key}_${from}_${after.plan_id || after.plan_name || ""}_${after.interval || ""}_${after.current_period_end || after.plan_changed_at || after.updated_at || "x"}`,
        accountKey: key, account: { id: key, ...after }, ref: key,
        build: async (ctx) => builders.planChanged(ctx, before, after, { priceMinor: await planPriceMinor(after).catch(() => null) }),
      }));
    }
    const b0 = before.wallet?.balance_micros;
    const b1 = after.wallet?.balance_micros;
    if (typeof b1 === "number" && b0 !== b1) {
      try {
        const r = await walletMoved(key, before, after);
        if (r) out.push(r);
      } catch (err) {
        logger.warn(`[billingNotices] low balance check for ${key}: ${scrub(err?.message)}`);
      }
    }
    return out;
  }

  // ----------------------------------------------------------------- events ----
  /** BillingEvent/{id} created: lifecycle deletion reminders, auto-recharge switched off. */
  async function onEventCreated(eventId, ev) {
    const key = ev?.account_key;
    if (!ev || !key) return [];
    if (ev.type === "agency.deletion_reminder" || ev.type === "agency.retention_started") {
      const started = ev.type === "agency.retention_started";
      const deletionAt = toMs(ev.data?.deletion_at);
      if (!deletionAt) return [];
      const daysLeft = Number.isFinite(Number(ev.data?.days_left)) ? Number(ev.data.days_left) : Math.ceil((deletionAt - clock()) / core.DAY);
      const finalDays = Math.min(...core.DELETION_REMINDER_DAYS);
      const final = !started && daysLeft <= finalDays;
      const bucket = started ? "scheduled" : final ? "final" : String([...core.DELETION_REMINDER_DAYS].sort((a, b) => a - b).find((d) => daysLeft <= d) ?? daysLeft);
      return [await emit(final ? "deletion_final" : "deletion_scheduled", {
        id: `deletion_${key}_${deletionAt}_${bucket}`, accountKey: key, ref: eventId,
        build: (ctx) => builders.deletionReminder(ctx, { daysLeft, deletionAt, final, started }),
      })];
    }
    if (ev.type === "wallet.auto_recharge_disabled") {
      return [await emit("auto_recharge_disabled", {
        id: `ardisabled_${key}_${eventId}`, accountKey: key, ref: eventId, agencyBell: true,
        build: (ctx, aud) => builders.autoRechargeDisabled(ctx, aud.account, { failures: ev.data?.failures }),
      })];
    }
    return [];
  }

  // ------------------------------------------------------------------- tick ----
  /** The plan's price in the account's currency, or null when it can't be known for sure (never guessed). */
  async function planPriceMinor(acc) {
    if (acc.plan_kind === "saas") return Number.isSafeInteger(acc.price_cents) ? acc.price_cents : null;
    const plan = core.getPlan(acc.plan_id);
    if (!plan) return null;
    const cur = String(acc.currency || "usd").toLowerCase();
    if (cur === "usd") return core.planPrice(plan, acc.interval);
    const cfg = await getDoc("BillingConfig", "prices");
    const v = cfg?.[cur.toUpperCase()]?.[plan.id];
    const n = v && typeof v === "object" ? v[acc.interval === "yearly" ? "year" : "month"] : null;
    return Number.isSafeInteger(n) ? n : null;
  }

  /** Daily: trial-ending reminders 7, 3 and 1 day(s) before trial_end (a missed day sends the next bucket once). */
  async function tick(now = clock(), { pageSize = 200, deadline = Infinity, timer = () => Date.now() } = {}) {
    const out = { checked: 0, trial_reminders: 0, complete: true };
    let after = null;
    for (;;) {
      if (timer() > deadline) { out.complete = false; break; }
      let q = col("BillingAccount").where("status", "==", "trialing").orderBy("__name__").limit(pageSize);
      if (after) q = q.startAfter(after);
      const snap = await q.get();
      for (const d of snap.docs) {
        out.checked++;
        const acc = { id: d.id, ...d.data() };
        const end = toMs(acc.trial_end);
        if (!end || end <= now) continue;
        const daysLeft = Math.ceil((end - now) / core.DAY);
        const bucket = TRIAL_REMINDER_DAYS.find((b) => daysLeft <= b);
        if (bucket === undefined) continue;
        const r = await emit("trial_ending", {
          id: `trial_${d.id}_${end}_${bucket}`, accountKey: d.id, account: acc, ref: d.id,
          build: async (ctx) => builders.trialEnding(ctx, acc, { daysLeft, priceMinor: await planPriceMinor(acc).catch(() => null) }),
        });
        if (r.status === "done") out.trial_reminders++;
      }
      if (snap.docs.length < pageSize) break;
      after = snap.docs[snap.docs.length - 1].id;
    }
    return out;
  }

  // --------------------------------------------------------- reconciliation ----
  /** A reconciliation report with findings -> the platform admins (bell + e-mail through the platform sender). */
  async function notifyReconciliation(report) {
    try {
      const admins = await platformAdmins();
      const aud = {
        key: null, scope: "platform", agency: true, whiteLabel: false, account: null, agencyId: null, subId: null,
        brand: platformBrand(), look: { name: platformBrand() }, accountName: "", people: admins, agencyOwners: [], billingEmail: null, link: "/platform", agencyLink: null,
      };
      const spec = builders.reconciliation({ brand: aud.brand, accountName: "", agency: true, now: clock(), link: aud.link }, report);
      return await deliver({ id: `recon_${report.date}`, kind: "reconciliation", aud, spec, ref: report.date });
    } catch (err) {
      logger.warn(`[billingNotices] reconciliation alert not sent: ${scrub(err?.message)}`);
      return { status: "failed" };
    }
  }

  return { onInvoiceWritten, onAccountWritten, onEventCreated, tick, notifyReconciliation, deliver, audienceFor, walletLevel, KINDS };
}

module.exports = { createBillingNotices, KINDS, TRIAL_REMINDER_DAYS, planMoved };
