/**
 * The language of the pages a sub-account's customers open (appointment links, document signing, published forms and
 * sites, social connect invites): the pure part, so tests can read it (docs/vps/I18N.md "Public pages").
 *
 * The visitor is not the CRM user: a CRM user's saved choice (profile or this device) never applies here. Sub-accounts
 * have no language setting yet, so the rule is the visitor's browser languages among the enabled ones, else English.
 */
import { resolveLanguage } from "./languages.js";

/** navigator.languages (or navigator.language) as a list; [] outside a browser. */
export function browserLanguages(nav = globalThis.navigator) {
  if (!nav) return [];
  return Array.isArray(nav.languages) && nav.languages.length ? [...nav.languages] : [nav.language].filter(Boolean);
}

/** The language a public page shows: the first enabled one among the visitor's browser languages, else English. */
export const visitorLanguage = ({ browser = browserLanguages() } = {}) => resolveLanguage({ browser });
