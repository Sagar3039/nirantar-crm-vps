// Tiny pub/sub so any component can ask the floating Dialer to open with a
// pre-filled number — instead of triggering the browser's tel: protocol.
const listeners = new Set();

export function requestDialer(number = "", autoDial = false) {
  listeners.forEach((l) => l(number, autoDial));
}

export function subscribeDialer(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/*
 * The browser phone for the power dialer (src/components/powerDialer). The Dialer in the top bar stays the ONLY place
 * that makes Twilio calls: it registers its controls here and reports what its call is doing; the power dialer starts
 * a call with startPhoneCall({ ref }) and waits for `ended` with the same ref. A call started this way shows no
 * after-call form in the Dialer (the power dialer has its own).
 *
 * phone: { phase: idle | dialing | ringing | connected | wrapup (the Dialer's own after-call form is open),
 *          ref (the power dialer's call, else null), muted, connectedAt, ended: { ref, callSid, seconds, answered, error } | null }
 */
const IDLE = Object.freeze({ phase: "idle", ref: null, muted: false, connectedAt: null, ended: null });
let phone = IDLE;
let controls = null;
let incoming = false;
const phoneListeners = new Set();

export const getPhone = () => phone;
export function subscribePhone(fn) {
  phoneListeners.add(fn);
  return () => phoneListeners.delete(fn);
}
/** The Dialer only. */
export function publishPhone(patch) {
  const next = { ...phone, ...patch };
  if (Object.keys(next).every((k) => next[k] === phone[k])) return;
  phone = next;
  phoneListeners.forEach((l) => l());
}
/** The Dialer only: { start({ number, ref, accountId }) -> true | false, hangUp(), setMuted(bool), open() }. */
export function registerPhone(c) {
  controls = c;
  return () => {
    if (controls !== c) return;
    controls = null;
    publishPhone(IDLE);
  };
}
/** IncomingCallListener: a call is ringing or being answered in this browser. */
export function setIncomingCall(on) { incoming = Boolean(on); }

/** Starts a call in the Dialer. -> null (started), "no_phone" (no dialer for this sub-account) or "busy". */
export function startPhoneCall({ number, ref, accountId }) {
  const why = phoneBlock();
  if (why) return why;
  publishPhone({ phase: "dialing", ref, ended: null, connectedAt: null });
  if (controls.start({ number, ref, accountId })) return null;
  publishPhone({ phase: "idle", ref: null });
  return "no_phone";
}
/** Can a call start now? -> null, "no_phone" or "busy" */
export const phoneBlock = () => (!controls ? "no_phone" : incoming || phone.phase !== "idle" ? "busy" : null);
export const hangUpPhone = () => controls?.hangUp();
export const mutePhone = (on) => controls?.setMuted(on);
export const openPhone = () => controls?.open();
