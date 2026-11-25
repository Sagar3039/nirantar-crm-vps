/**
 * What every sender of many emails shares (campaigns, bulk email, workflow emails, review requests):
 *
 *   resolveSender(subAccountId, opts)   the account that carries the email (lib/emailSender.js decides, nothing else)
 *   pacerFor(sender, subAccountId)      spaces sends below the account's send rate. AWS SES allows 14 a second by
 *                                       default and 1 a second in its sandbox; every worker of one instance that uses
 *                                       the same account shares one pacer. A throttled send halves the rate, a run of
 *                                       accepted ones brings it back (several instances settle on their share).
 *   isServiceProvider(provider)         sent through an email service (its events say delivered / bounced), not through
 *                                       a connected Gmail / Outlook mailbox (accepted = delivered)
 *   backoffMs(n)                        how long a loop waits after its n-th throttled round in a row
 */

const deps = {
  resolveSender: (...args) => require("./emailSender").resolveSender(...args),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

const resolveSender = async (...args) => deps.resolveSender(...args);

/** Below SES's default 14 a second, so password resets and one-to-one email always find room. */
const DEFAULT_PER_SECOND = 10;
const MIN_PER_SECOND = 0.5;
const RECOVER_AFTER = 40; // accepted sends in a row before the rate goes up again

function createPacer(perSecond = DEFAULT_PER_SECOND) {
  let rate = perSecond;
  let nextAt = 0;
  let accepted = 0;
  return {
    get rate() { return rate; },
    /** Waits for this worker's slot. */
    async take() {
      const now = deps.now();
      const at = Math.max(now, nextAt);
      nextAt = at + 1000 / rate;
      if (at > now) await deps.sleep(at - now);
    },
    /** The account refused a send for going too fast. */
    slowDown() {
      rate = Math.max(MIN_PER_SECOND, rate / 2);
      accepted = 0;
      nextAt = Math.max(nextAt, deps.now() + 1000);
    },
    ok() {
      accepted += 1;
      if (accepted < RECOVER_AFTER || rate >= perSecond) return;
      accepted = 0;
      rate = Math.min(perSecond, rate * 1.25);
    },
  };
}

/** The account's own limit when it is known (saved with its settings), kept 30% below for everything else it sends. */
function perSecondOf(sender) {
  const max = Number(sender?.settings?.ses?.max_send_rate ?? sender?.settings?.ses?.max_rate);
  if (!(max > 0)) return DEFAULT_PER_SECOND;
  return Math.min(50, Math.max(MIN_PER_SECOND, max > 1 ? max * 0.7 : max));
}

const pacers = new Map();
function pacerFor(sender, subAccountId) {
  const key = sender?.account === "platform" ? "platform" : `own:${subAccountId || ""}`;
  if (!pacers.has(key)) {
    if (pacers.size >= 200) pacers.clear();
    pacers.set(key, createPacer(perSecondOf(sender)));
  }
  return pacers.get(key);
}

const isServiceProvider = (provider) => provider === "ses" || provider === "sendgrid";

const backoffMs = (n) => Math.min(30000, 1000 * 2 ** Math.max(0, Math.min(5, n - 1)));
/** Throttled rounds in a row before a loop gives the rest to a later run. */
const MAX_THROTTLED_ROUNDS = 6;

module.exports = { deps, resolveSender, createPacer, pacerFor, perSecondOf, isServiceProvider, backoffMs, MAX_THROTTLED_ROUNDS, DEFAULT_PER_SECOND, MIN_PER_SECOND };
