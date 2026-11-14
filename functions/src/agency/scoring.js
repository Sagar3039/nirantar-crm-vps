/**
 * Contact scoring (Settings -> Manage Scoring). Rules live on SubAccount.scoring_rules:
 *   [{ id, type, points, ...params }]
 * Types:
 *   has_tag        { tag }            contact.tags contains tag (case-insensitive)
 *   field_equals   { field, value }   contact[field] (or contact.custom_fields[field]) equals value (case-insensitive for strings)
 *   field_present  { field }          contact[field] / custom_fields[field] is non-empty
 *   source_equals  { value }          contact.source equals value (case-insensitive)
 *   email_present  {}                 contact.email is non-empty
 *   phone_present  {}                 contact.phone is non-empty
 * points may be negative. Disabled rules (enabled === false) are skipped. The score is the sum, rounded.
 */
const RULE_TYPES = ["has_tag", "field_equals", "field_present", "source_equals", "email_present", "phone_present"];
const MAX_RULES = 100;

const norm = (v) => (typeof v === "string" ? v.trim().toLowerCase() : v);
const isFilled = (v) => !(v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0));

function fieldValue(contact, field) {
  if (!field) return undefined;
  const f = String(field);
  if (contact[f] !== undefined) return contact[f];
  const cf = contact.custom_fields || contact.customFields;
  if (cf && typeof cf === "object") return cf[f];
  return undefined;
}

function ruleMatches(contact, rule) {
  switch (rule.type) {
    case "has_tag": {
      const tags = Array.isArray(contact.tags) ? contact.tags.map(norm) : [];
      return Boolean(rule.tag) && tags.includes(norm(rule.tag));
    }
    case "field_equals": {
      const v = fieldValue(contact, rule.field);
      if (Array.isArray(v)) return v.map(norm).includes(norm(rule.value));
      return isFilled(v) && norm(String(v)) === norm(String(rule.value ?? ""));
    }
    case "field_present":
      return isFilled(fieldValue(contact, rule.field));
    case "source_equals":
      return isFilled(contact.source) && norm(contact.source) === norm(rule.value);
    case "email_present":
      return isFilled(contact.email);
    case "phone_present":
      return isFilled(contact.phone) || isFilled(contact.phone_number);
    default:
      return false;
  }
}

function computeContactScore(contact, rules) {
  if (!contact || !Array.isArray(rules)) return 0;
  let total = 0;
  for (const rule of rules.slice(0, MAX_RULES)) {
    if (!rule || rule.enabled === false || !RULE_TYPES.includes(rule.type)) continue;
    const pts = Number(rule.points);
    if (!Number.isFinite(pts)) continue;
    if (ruleMatches(contact, rule)) total += pts;
  }
  return Math.round(total);
}

/** Should the trigger write? Only when the stored score differs (prevents the write -> trigger loop). */
function scoreUpdate(contact, rules, { clearWhenNoRules = false } = {}) {
  if (!contact) return null;
  const hasRules = Array.isArray(rules) && rules.length > 0;
  // With no rules the trigger leaves the score alone; only an explicit recompute resets it to 0.
  if (!hasRules && (!clearWhenNoRules || contact.score === undefined || contact.score === null)) return null;
  const score = hasRules ? computeContactScore(contact, rules) : 0;
  if (contact.score === score) return null;
  return { score };
}

module.exports = { computeContactScore, ruleMatches, scoreUpdate, RULE_TYPES, MAX_RULES };
