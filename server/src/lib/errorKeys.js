/**
 * Stable keys for the error messages the API sends to people (docs/vps/I18N.md, "Server errors"). The error handler
 * adds `error.key` (and `error.params`) to the JSON when the English message has one; the web app shows
 * `errors:server.<key>` in the person's language and falls back to the English `message`.
 * The English messages are unchanged (tests, logs and older clients read them).
 *
 * Every message thrown in server/src has a key: the hand-picked ones below, and errorCatalog.json, which
 * `node scripts/server-error-keys.mjs --write` keeps up to date (tests/server-error-text.test.js fails when a new
 * message has none). Translate new keys in src/i18n/resources/<language>/errors/server.json.
 *   errorKey(message) -> { key, params? } | null
 */
import { readFileSync } from "node:fs";

/** The most frequent messages, with readable keys (several wordings can share one). */
export const HAND_EXACT = Object.freeze({
  "Something went wrong on the server.": "server_error",
  "You must be signed in.": "signed_out",
  "Your sign-in has expired. Sign in again.": "session_expired",
  "That record already exists.": "already_exists",
  "A value has the wrong format.": "wrong_format",
  "Contact not found.": "contact_not_found",
  "Company not found.": "company_not_found",
  "Sub-account not found.": "sub_account_not_found",
  "Agency not found.": "agency_not_found",
  "Workflow not found.": "workflow_not_found",
  "That workflow no longer exists.": "workflow_not_found",
  "Pipeline not found.": "pipeline_not_found",
  "Note not found.": "note_not_found",
  "File not found.": "file_not_found",
  "Message not found.": "message_not_found",
  "Record not found.": "record_not_found",
  "Not found.": "record_not_found",
  "Enter a valid email address.": "invalid_email",
  "That email address doesn't look valid.": "invalid_email",
  "Too many requests. Try again in a minute.": "rate_limited",
  "Too many requests. Please wait a minute and try again.": "rate_limited",
  "This action requires a platform admin.": "platform_admin_only",
  "Only platform admins can do this.": "platform_admin_only",
  "This action requires a sub-account admin.": "sub_account_admin_only",
  "Viewers have read-only access.": "viewer_read_only",
  "You do not have access to this sub-account.": "no_sub_account_access",
  "You do not have access to this agency.": "no_agency_access",
  "Your access to this sub-account has been disabled.": "sub_account_access_disabled",
  "This account is disabled. Ask your administrator to re-enable it.": "account_disabled",
  "Your account has not been approved yet. Ask an admin to approve you from the Team page.": "account_not_approved",
  "This account is locked. Contact your agency.": "account_locked",
  "This sub-account is locked. Contact your agency.": "sub_account_locked",
  "The platform is in maintenance mode; changes are paused for a few minutes.": "maintenance",
  "The wallet balance is too low for AI. Top up in Settings → Billing.": "wallet_low_ai",
  "That company is not in this sub-account.": "company_not_in_sub_account",
});

/** Hand-picked messages built with a value: the pattern, its key and the names of its captured values. */
export const HAND_PATTERNS = Object.freeze([
  [/^You do not have permission to (\w+) ([\w ]+)\.$/, "no_permission", []],
  [/^You don't have permission to .+ in this sub-account\. Ask an admin to change your role\.$/, "no_permission_role", []],
  [/^You are using the AI very quickly\. Wait (\d+) seconds and try again\.$/, "ai_too_fast", ["seconds"]],
]);

/** The English text of each hand-picked key (the source of the dictionaries). */
export const HAND_ENGLISH = Object.freeze({
  server_error: "Something went wrong on the server.",
  signed_out: "You must be signed in.",
  session_expired: "Your sign-in has expired. Sign in again.",
  already_exists: "That record already exists.",
  wrong_format: "A value has the wrong format.",
  contact_not_found: "Contact not found.",
  company_not_found: "Company not found.",
  sub_account_not_found: "Sub-account not found.",
  agency_not_found: "Agency not found.",
  workflow_not_found: "Workflow not found.",
  pipeline_not_found: "Pipeline not found.",
  note_not_found: "Note not found.",
  file_not_found: "File not found.",
  message_not_found: "Message not found.",
  record_not_found: "Record not found.",
  invalid_email: "Enter a valid email address.",
  rate_limited: "Too many requests. Try again in a minute.",
  platform_admin_only: "This action requires a platform admin.",
  sub_account_admin_only: "This action requires a sub-account admin.",
  viewer_read_only: "Viewers have read-only access.",
  no_sub_account_access: "You do not have access to this sub-account.",
  no_agency_access: "You do not have access to this agency.",
  sub_account_access_disabled: "Your access to this sub-account has been disabled.",
  account_disabled: "This account is disabled. Ask your administrator to re-enable it.",
  account_not_approved: "Your account has not been approved yet. Ask an admin to approve you from the Team page.",
  account_locked: "This account is locked. Contact your agency.",
  sub_account_locked: "This sub-account is locked. Contact your agency.",
  maintenance: "The platform is in maintenance mode; changes are paused for a few minutes.",
  wallet_low_ai: "The wallet balance is too low for AI. Top up in Settings → Billing.",
  company_not_in_sub_account: "That company is not in this sub-account.",
  no_permission: "You don't have permission to do this.",
  no_permission_role: "You don't have permission to do this in this sub-account. Ask an admin to change your role.",
  ai_too_fast: "You are using the AI very quickly. Wait {{seconds}} seconds and try again.",
});

const catalog = (() => {
  try {
    return JSON.parse(readFileSync(new URL("./errorCatalog.json", import.meta.url), "utf8"));
  } catch {
    return { exact: {}, patterns: [] };
  }
})();
const EXACT = new Map([...Object.entries(catalog.exact || {}), ...Object.entries(HAND_EXACT)]);
const PATTERNS = [...HAND_PATTERNS, ...(catalog.patterns || []).map((p) => [new RegExp(p.regex), p.key, p.params])];

export function errorKey(message) {
  const m = String(message ?? "");
  const key = EXACT.get(m);
  if (key) return { key };
  for (const [re, k, names] of PATTERNS) {
    const hit = re.exec(m);
    if (hit) return names.length ? { key: k, params: Object.fromEntries(names.map((n, i) => [n, hit[i + 1]])) } : { key: k };
  }
  return null;
}

export const ERROR_KEYS = Object.freeze([...new Set([...EXACT.values(), ...PATTERNS.map((p) => p[1])])]);
