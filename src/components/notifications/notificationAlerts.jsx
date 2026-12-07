/**
 * How a newly arrived notification gets the person's attention: an in-app toast (sonner), a desktop notification
 * when the tab is in the background and they allowed it, a soft chime if they switched sound on, and the unread
 * count in the browser tab title. Device choices live in localStorage (useAlertPrefs in notificationUtils.js).
 *
 * Arrivals are buffered for ALERT_LIMITS.bufferMs and announced as one group, paced by planAlerts (at most 3 toasts +
 * one running "N more" toast per 10 s, one chime per 5 s, one fixed-tag desktop summary for bursts). With several
 * tabs open, only the tab that claims an id first announces it; the others just update the badge and title.
 */
import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import { iconForType } from "./NotificationIcon";
import { t } from "@/i18n";
import {
  ALERT_LIMITS, EMPTY_ALERT_STATE, claimIds, hasUnreadPrefix, planAlerts, safeLink, screenOwnsTitleCount, sortNewestFirst,
  stripUnreadPrefix, withUnreadPrefix,
} from "./notificationUtils";

/* ------------------------------------------------------------------ desktop notifications ------------------------------------------------------------------ */

// Chrome on Android exposes window.Notification but throws "Illegal constructor" (only service workers may show
// notifications there). Once seen, desktop notifications count as unsupported in this tab.
let constructorBroken = false;

export const desktopSupported = () => typeof window !== "undefined" && "Notification" in window && !constructorBroken;

/** "granted" | "denied" | "default" | "unsupported" */
export function desktopPermission() {
  return desktopSupported() ? window.Notification.permission : "unsupported";
}

/** Asks the browser (must run from a click). Resolves with the new permission. */
export function requestDesktopPermission() {
  if (!desktopSupported()) return Promise.resolve("unsupported");
  return new Promise((resolve) => {
    try {
      // Older Safari only supports the callback form; newer browsers return a promise.
      const result = window.Notification.requestPermission((p) => resolve(p));
      if (result && typeof result.then === "function") result.then(resolve, () => resolve(desktopPermission()));
    } catch (err) {
      console.warn("[notifications] permission request failed:", err?.message);
      resolve(desktopPermission());
    }
  });
}

function faviconUrl() {
  try {
    return document.querySelector("link[rel~='icon']")?.href || undefined;
  } catch {
    return undefined;
  }
}

/** new Notification(...) or null; a TypeError ("Illegal constructor") marks this browser unsupported. */
function construct(title, options) {
  if (!desktopSupported() || window.Notification.permission !== "granted") return null;
  try {
    return new window.Notification(title, { icon: faviconUrl(), ...options });
  } catch (err) {
    if (err instanceof TypeError || /illegal constructor/i.test(String(err?.message || ""))) constructorBroken = true;
    console.debug("[notifications] desktop notification failed:", err?.message);
    return null;
  }
}

function onClickFocus(dn, then) {
  dn.onclick = () => {
    try {
      window.focus();
    } catch {
      /* some browsers refuse focus(); the navigation still happens */
    }
    then?.();
    dn.close();
  };
}

/** One OS notification; clicking it focuses this tab and opens the notification. */
export function showDesktopNotification(n, onOpen) {
  const dn = construct(n.title || t("notifications:alerts.untitled"), {
    body: [n.sub_account_name, n.body].filter(Boolean).join(" · ").slice(0, 240),
    tag: `nirantar-${n.id}`,
  });
  if (dn) onClickFocus(dn, () => onOpen?.(n));
  return dn;
}

/** One OS notification standing for a burst (fixed tag, so a newer summary replaces the older one). */
function showDesktopSummary(total, list, onViewAll) {
  const titles = list.slice(0, 3).map((n) => n.title).filter(Boolean);
  const dn = construct(t("notifications:alerts.desktop_summary", { count: total }), {
    body: titles.join("\n").slice(0, 240),
    tag: "nirantar-summary",
  });
  if (dn) onClickFocus(dn, () => onViewAll?.());
  return dn;
}

/**
 * Called when the person switches desktop notifications on (permission already granted): shows a short confirmation,
 * which also proves this browser can show them. Returns false when it cannot (e.g. Chrome on Android).
 */
export function testDesktopNotification() {
  const dn = construct(t("notifications:alerts.test_title"), { body: t("notifications:alerts.test_body"), tag: "nirantar-test" });
  if (!dn) return false;
  setTimeout(() => {
    try {
      dn.close();
    } catch {
      /* already closed */
    }
  }, 4000);
  return true;
}

/* ------------------------------------------------------------------ sound ------------------------------------------------------------------ */

let audioCtx = null;

/**
 * A short, quiet two-note chime made with WebAudio (no sound files). Skipped before the person has interacted with
 * the page (browsers block audio then anyway) and silently does nothing if audio is unavailable.
 */
export function playChime() {
  try {
    if (typeof navigator !== "undefined" && navigator.userActivation && navigator.userActivation.hasBeenActive === false) return;
    const Ctx = typeof window !== "undefined" ? window.AudioContext || window.webkitAudioContext : null;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime + 0.01;
    [
      [880, 0],
      [1174.66, 0.11],
    ].forEach(([freq, offset]) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t0 + offset);
      gain.gain.setValueAtTime(0.0001, t0 + offset);
      gain.gain.exponentialRampToValueAtTime(0.06, t0 + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.32);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + 0.34);
    });
  } catch (err) {
    console.debug("[notifications] chime failed:", err?.message);
  }
}

/* ------------------------------------------------------------------ one announcer across tabs ------------------------------------------------------------------ */

const CLAIMS_KEY = "nirantar_notification_claims";

function claimInStorage(ids) {
  let stored = {};
  try {
    stored = JSON.parse(window.localStorage.getItem(CLAIMS_KEY) || "{}") || {};
  } catch {
    stored = {};
  }
  const { mine, claims } = claimIds(stored, ids, Date.now());
  try {
    window.localStorage.setItem(CLAIMS_KEY, JSON.stringify(claims));
  } catch {
    return ids; // no storage: tabs can't coordinate, so this one announces
  }
  return mine;
}

/** The ids this tab gets to announce (Web Locks make the read-modify-write atomic across tabs where supported). */
async function claimAcrossTabs(ids) {
  try {
    if (typeof navigator !== "undefined" && navigator.locks?.request) {
      return await navigator.locks.request("nirantar-notification-claims", () => claimInStorage(ids));
    }
  } catch (err) {
    console.debug("[notifications] tab lock unavailable:", err?.message);
  }
  return claimInStorage(ids);
}

/* ------------------------------------------------------------------ arrivals ------------------------------------------------------------------ */

const announced = new Set(); // across bell instances (agency <-> sub-account layout switches)
let pending = [];
let flushTimer = null;
let pacing = EMPTY_ALERT_STATE;
let getContext = null; // () => { prefs, onOpen, onViewAll } of the mounted bell

/** The mounted bell registers how to open things and the current prefs. Returns the unregister function. */
export function registerAnnouncer(getter) {
  getContext = getter;
  return () => {
    if (getContext === getter) getContext = null;
  };
}

/** Drops queued (not yet announced) arrivals, e.g. when the signed-in user changes. */
export function cancelArrivals() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  pending = [];
}

/** Queues newly arrived notifications; they are announced together after a short pause. */
export function queueArrivals(list) {
  for (const n of list || []) {
    if (!n?.id || announced.has(n.id)) continue;
    announced.add(n.id);
    pending.push(n);
  }
  if (pending.length && !flushTimer) flushTimer = setTimeout(flushArrivals, ALERT_LIMITS.bufferMs);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function flushArrivals() {
  flushTimer = null;
  const batch = sortNewestFirst(pending);
  pending = [];
  if (!batch.length || !getContext) return;
  // A visible tab gets the first chance to claim, so the toast shows where the person is looking.
  if (typeof document !== "undefined" && document.visibilityState === "hidden") await sleep(400);
  const mineIds = new Set(await claimAcrossTabs(batch.map((n) => n.id)));
  const mine = batch.filter((n) => mineIds.has(n.id));
  const ctx = getContext?.();
  if (mine.length && ctx) announceGroup(mine, ctx);
}

function showToast(n, onOpen) {
  const link = safeLink(n.link);
  const description = [n.sub_account_name, n.body].filter(Boolean).join(" · ");
  const Icon = iconForType(n.type);
  toast(n.title || t("notifications:alerts.untitled"), {
    id: `notification-${n.id}`,
    description: description ? description.slice(0, 160) : undefined,
    icon: <Icon aria-hidden="true" className="h-4 w-4" />,
    duration: 8000,
    action: link ? { label: t("common:actions.open"), onClick: () => onOpen?.(n) } : undefined,
  });
}

/** Announces one group (newest first) within the pacing limits. */
function announceGroup(list, { prefs, onOpen, onViewAll }) {
  const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
  const plan = planAlerts(list.length, pacing, Date.now(), {
    toast: prefs?.toast !== false,
    sound: Boolean(prefs?.sound),
    desktop: Boolean(prefs?.desktop) && hidden && desktopPermission() === "granted",
  });
  pacing = plan.state;

  // Oldest first so the newest ends up on top of the stack.
  list.slice(0, plan.toasts).reverse().forEach((n) => showToast(n, onOpen));
  if (plan.summaryCount) {
    toast(t("notifications:alerts.more", { count: plan.summaryCount }), {
      id: "notification-summary", // one running summary, updated in place
      duration: 8000,
      action: onViewAll ? { label: t("common:actions.view_all"), onClick: () => onViewAll() } : undefined,
    });
  }

  if (plan.desktop === "single") showDesktopNotification(list[0], onOpen);
  else if (plan.desktop === "summary") showDesktopSummary(plan.desktopCount, list, onViewAll);

  if (plan.chime) playChime();
}

/* ------------------------------------------------------------------ tab title ------------------------------------------------------------------ */

/**
 * Keeps "(3) " in front of the tab title while there are unread notifications, and takes it off on unmount.
 * Re-applies it when something else rewrites the title (agency branding) and replaces any count it did not write
 * (e.g. a stale one), except on screens that show their own count (Conversations, see screenOwnsTitleCount).
 */
export function useUnreadTitle(count, pathname = "") {
  const ownRef = useRef(null);
  const countRef = useRef(count);
  const pathRef = useRef(pathname);
  countRef.current = count;
  pathRef.current = pathname;

  const apply = useCallback(() => {
    if (typeof document === "undefined") return;
    const cur = document.title;
    if (hasUnreadPrefix(cur) && cur !== ownRef.current && screenOwnsTitleCount(pathRef.current)) return;
    const next = withUnreadPrefix(cur, countRef.current);
    ownRef.current = next;
    if (next !== cur) document.title = next;
  }, []);

  useEffect(() => {
    apply();
  }, [count, pathname, apply]);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    let obs = null;
    if (typeof MutationObserver !== "undefined" && document.head) {
      obs = new MutationObserver(() => apply());
      obs.observe(document.head, { subtree: true, childList: true, characterData: true });
    }
    return () => {
      obs?.disconnect();
      if (document.title === ownRef.current) document.title = stripUnreadPrefix(document.title);
      ownRef.current = null;
    };
  }, [apply]);
}
