/**
 * Card customization rules shared by the card, the Customize Card drawer and the saved settings (pure, no Firebase).
 * Config shape: { layout: "default" | "compact" | "unlabeled", enabledFields: [field ids], maxFields: 8,
 *                 quickActions: { call, chat, tags, notes, tasks, appointment } }
 */
import {
  FIELD_DEFINITIONS,
  ADD_FIELD_GROUPS,
  DEFAULT_CUSTOMIZE_CARD_CONFIG,
  DEFAULT_QUICK_ACTIONS,
  migrateOldCardFields
} from "../pipelineConstants.js";

export const MAX_CARD_FIELDS = 8;
export const LOCKED_FIELD = "opportunity_name";
const LAYOUTS = ["default", "compact", "unlabeled"];

/**
 * Fields the app has no data for (no engagement scoring, no associated contacts, no close-date history), so they are
 * not offered on the card and are dropped from saved settings instead of showing an empty or made-up value.
 */
export const UNSUPPORTED_CARD_FIELDS = new Set([
  "engagement_score",
  "additional_contacts",
  "forecast_slippage_count",
  "forecast_slippage_days"
]);

export const isCardField = (id) => Boolean(FIELD_DEFINITIONS[id]) && !UNSUPPORTED_CARD_FIELDS.has(id);

/**
 * A field's name: "Created on (EDT)" -> "Created on" (dates are shown in the viewer's own time zone). `t` (the
 * "pipeline" namespace's) gives it in the person's language; English without it.
 */
export function cardFieldLabel(id, t = null) {
  const label = (FIELD_DEFINITIONS[id]?.label || id).replace(/\s*\(EDT\)/g, "");
  return t ? t(`card.fields.${id}`, { defaultValue: label }) : label;
}

/**
 * The "Add fields" groups without the unsupported fields, plus "Basics" (owner, value, source...: shown by default
 * and in no other group, so once removed they could not be added back).
 */
const BASICS_GROUP = {
  id: "core",
  title: "Basics", // i18n-ignore: English fallback; the drawer shows t(`card.groups.${id}`)
  fieldKeys: Object.values(FIELD_DEFINITIONS).filter((d) => d.group === "core" && !d.locked).map((d) => d.id)
};
export const CARD_FIELD_GROUPS = [BASICS_GROUP, ...ADD_FIELD_GROUPS]
  .map((g) => ({ ...g, fieldKeys: g.fieldKeys.filter(isCardField) }))
  .filter((g) => g.fieldKeys.length > 0);

/**
 * A complete, valid config from anything saved (current shape, the older { showValue, ... } flags, junk):
 * known supported fields only, no duplicates, the opportunity name first, at most 8 fields, every quick action set.
 */
export function sanitizeCardConfig(raw) {
  const base = raw && typeof raw === "object" && Array.isArray(raw.enabledFields)
    ? raw
    : raw && typeof raw === "object" && Object.keys(raw).some((k) => k.startsWith("show"))
      ? migrateOldCardFields(raw)
      : DEFAULT_CUSTOMIZE_CARD_CONFIG;
  const seen = new Set([LOCKED_FIELD]);
  const fields = [LOCKED_FIELD];
  for (const id of base.enabledFields || []) {
    if (!isCardField(id) || seen.has(id)) continue;
    seen.add(id);
    fields.push(id);
  }
  const qa = base.quickActions && typeof base.quickActions === "object" ? base.quickActions : {};
  const quickActions = {};
  for (const key of Object.keys(DEFAULT_QUICK_ACTIONS)) quickActions[key] = key in qa ? Boolean(qa[key]) : DEFAULT_QUICK_ACTIONS[key];
  return {
    layout: LAYOUTS.includes(base.layout) ? base.layout : "default",
    enabledFields: fields.slice(0, MAX_CARD_FIELDS),
    maxFields: MAX_CARD_FIELDS,
    quickActions
  };
}

/**
 * Moves field `id` to where `targetId` is (before it when moving up, after it when moving down), by id so it works
 * on a filtered list too. The locked opportunity name always stays first.
 */
export function moveFieldNear(list, id, targetId) {
  const from = list.indexOf(id);
  const to = list.indexOf(targetId);
  if (from < 0 || to < 0 || from === to || id === LOCKED_FIELD || targetId === LOCKED_FIELD) return list;
  const next = [...list];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** Adds or removes a field; adding past the limit returns the list unchanged (callers tell the user why). */
export function toggleCardField(list, id) {
  if (id === LOCKED_FIELD) return list;
  if (list.includes(id)) return list.filter((f) => f !== id);
  if (list.length >= MAX_CARD_FIELDS || !isCardField(id)) return list;
  return [...list, id];
}
