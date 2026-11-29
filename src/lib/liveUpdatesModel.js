/**
 * Which live-update events (the per-sub-account SSE stream, contactsApi.subscribeAccount) a VPS screen reloads on, and
 * the debounce that folds a burst of them into one reload. Pure: no "@/" imports (Node tests load it).
 *
 * Event: { type: "change", topic, entity_type, entity_id, changed } | { type: "resync" } (server/src/events/hub.js).
 * The entity types are the outbox kinds the server writes (docstore tables: 951-955 migrations; sites / memberships:
 * 701 / 702; forms: 992_audit_sources.sql).
 */
export const LIVE_ENTITY_TYPES = Object.freeze({
  sites: new Set(["site", "form"]),
  memberships: new Set(["member", "member_access"]),
  ai: new Set(["ai_agent", "ai_suggestion", "ai_usage"]),
  reputation: new Set(["review", "review_request", "reputation_settings"]),
  livechat: new Set(["chat_session", "chat_message", "chat_widget"]),
});

/** Does this event concern the screen? `match(ev)` optionally narrows it further (one contact, one chat session). */
export function wantsEvent(ev, types, match = null) {
  if (!ev) return false;
  if (ev.type === "resync") return true;
  if (ev.type && ev.type !== "change") return false;
  if (!types.has(ev.entity_type)) return false;
  return match ? Boolean(match(ev)) : true;
}

/**
 * fn called at most once per `ms` after the last call (trailing edge) -> { push(ev), cancel() }. A bulk change sends
 * many events in one batch; the screen reads its list once.
 */
export function debounced(fn, ms = 400, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let t = null;
  let last = null;
  return {
    push(ev) {
      last = ev;
      if (t) clearTimer(t);
      t = setTimer(() => { t = null; fn(last); }, ms);
    },
    cancel() { if (t) clearTimer(t); t = null; },
  };
}
