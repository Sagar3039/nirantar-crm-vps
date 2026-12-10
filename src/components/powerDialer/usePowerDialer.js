import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { getPhone, hangUpPhone, phoneBlock, startPhoneCall, subscribePhone } from "@/lib/dialerStore";
import { dialDialerContact, dialerTabId, getDialerSession, nextDialerContact, saveDialerOutcome, updateDialerSession } from "@/lib/powerDialerApi";
import { useTranslation } from "@/i18n/react";

/**
 * One calling session on this page: the server keeps the queue (src/lib/powerDialerApi.js), the Dialer in the top bar
 * makes the calls (src/lib/dialerStore.js). Nothing is called until the person presses Start / Resume / Call here.
 *
 * stage: loading | error | finished | other_tab | calling | outcome | contact (one in hand, not called) | countdown | ready
 */
export function usePowerDialer(accountId, id) {
  const { t } = useTranslation("conversations");
  const phone = useSyncExternalStore(subscribePhone, getPhone, getPhone);
  const [data, setData] = useState(null); // { session, current, items }
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsk] = useState(null); // { item, reason: hours | recent, ... }: call anyway?
  const [count, setCount] = useState(null); // seconds until the next call
  const working = useRef(false);
  const confirmed = useRef({ item: null, list: [] }); // what the person agreed to for the contact in hand
  const alive = useRef(true);
  const tab = dialerTabId();

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await getDialerSession(accountId, id);
      if (alive.current) { setData(r); setError(null); }
    } catch (err) {
      if (alive.current) setError(err);
    }
  }, [accountId, id]);
  useEffect(() => { load(); }, [load]);

  const session = data?.session || null;
  const current = data?.current || null;
  const currentId = current?.id || null;
  // Both belong to one contact: for another one they count as not asked / not agreed (no effect clears them late).
  const ask = asked && asked.item === currentId ? asked : null;
  const agreed = (itemId) => (confirmed.current.item === itemId ? confirmed.current.list : []);

  const mine = Boolean(current && current.tab === tab);
  const live = Boolean(current && phone.phase !== "idle" && phone.ref && phone.ref.startsWith(`${current.id}:`));
  const ended = current && phone.ended && phone.ended.ref === `${current.id}:${current.attempts}` ? phone.ended : null;

  /** One request at a time; errors are shown, and the session is read again. */
  const run = async (fn) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(err?.message || t("powerDialer.errors.failed"));
      await load();
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const show = (r) => {
    if (alive.current) setData({ session: r.session, current: r.current, items: r.items });
    return r;
  };
  const activate = async () => {
    if (session.status !== "active") show(await updateDialerSession(accountId, id, { status: "active" }));
  };
  const phoneReady = () => {
    const why = phoneBlock();
    if (why) toast.error(t(`powerDialer.errors.${why}`));
    return !why;
  };

  /** Calls the contact in hand, after the server's last check. Never twice: the server counts the attempts. */
  const place = async (item) => {
    if (!phoneReady()) return;
    const r = show(await dialDialerContact(accountId, id, item.id, { tab, attempt: item.attempts, confirm: agreed(item.id) }));
    if (r.ok) {
      if (alive.current) setAsk(null);
      // left the page while the server answered: nothing is called from a page nobody sees
      const failed = alive.current ? startPhoneCall({ number: r.number, ref: `${item.id}:${r.current.attempts}`, accountId }) : "no_phone";
      if (failed && alive.current) toast.error(t(`powerDialer.errors.${failed}`));
      return;
    }
    if (r.skipped) { // Do Not Disturb, deleted ... since the list was made
      toast.info(t(`powerDialer.skipped.${r.reason}`));
      await take();
      return;
    }
    if (alive.current) setAsk({ item: item.id, reason: r.reason, local_time: r.local_time, timezone: r.timezone, called_at: r.called_at });
  };
  /** The next contact, and the call. */
  const take = async (takeOver = false) => {
    const r = show(await nextDialerContact(accountId, id, { tab, ...(takeOver ? { take_over: true } : {}) }));
    if (r.current && !takeOver && r.current.attempts === 0 && alive.current) await place(r.current);
  };
  /** After an outcome / skip: the countdown to the next call, when it is on. */
  const after = (r) => {
    if (alive.current && r.session.status === "active" && r.session.waiting > 0 && r.session.settings.auto_next) setCount(r.session.settings.countdown);
  };

  const next = () => run(async () => {
    setCount(null);
    if (!phoneReady()) return;
    await activate();
    await take();
  });
  const takeOver = () => run(async () => {
    await activate();
    await take(true);
  });
  const call = (agreeTo = null) => run(async () => {
    if (agreeTo) confirmed.current = { item: current.id, list: [...new Set([...agreed(current.id), agreeTo])] };
    await activate();
    await place(current);
  });
  const save = (o) => run(async () => after(show(await saveDialerOutcome(accountId, id, current.id, { tab, ...o, call_sid: ended?.callSid || null }))));
  const skip = (note = "") => run(async () => after(show(await saveDialerOutcome(accountId, id, current.id, { tab, skip: true, note, call_sid: ended?.callSid || null }))));
  const update = (patch) => run(async () => show(await updateDialerSession(accountId, id, patch)));
  const pause = () => { setCount(null); return update({ status: "paused" }); };
  const finish = () => {
    setCount(null);
    if (live) hangUpPhone();
    return update({ status: "finished" });
  };

  const nextRef = useRef(next);
  nextRef.current = next;
  useEffect(() => {
    if (count === null) return undefined;
    if (count <= 0) { nextRef.current(); return undefined; }
    const timer = setTimeout(() => setCount((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(timer);
  }, [count]);

  let stage = "ready";
  if (!data) stage = error ? "error" : "loading";
  else if (current && live) stage = "calling";
  else if (current && !mine) stage = "other_tab";
  else if (current) stage = current.attempts > 0 ? "outcome" : "contact";
  else if (session.status === "finished") stage = "finished";
  else if (count !== null) stage = "countdown";

  return { data, error, busy, ask, count, stage, phone, ended, load, next, takeOver, call, save, skip, pause, finish, update, stopCountdown: () => setCount(null) };
}
