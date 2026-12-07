/**
 * Agency.labs flags. Each one is read by the agency Layout; add a flag here only together with the code that reads it.
 * `key` is what is saved; the name and description are shown through `labName` / `labDesc` (settings:agency.labs.flags.*),
 * which take the screen's `t` and fall back to English (node tests, no translator).
 */
export const LAB_FLAGS = [
  { key: "agency_header_dialer", default: true },
  { key: "agency_quick_notes", default: true },
  { key: "agency_custom_links", default: true },
];

const english = (key, o = {}) => o.defaultValue || key;

const LAB_TEXT = (t = english) => ({
  agency_header_dialer: {
    name: t("agency.labs.flags.agency_header_dialer.name", { defaultValue: "Dialer in the agency header" }),
    desc: t("agency.labs.flags.agency_header_dialer.desc", { defaultValue: "Show the phone dialer in the agency workspace header. When off, browser calls cannot be placed or answered from agency pages (sub-account pages are not affected)." }),
  },
  agency_quick_notes: {
    name: t("agency.labs.flags.agency_quick_notes.name", { defaultValue: "Quick Notes in the agency header" }),
    desc: t("agency.labs.flags.agency_quick_notes.desc", { defaultValue: "Show the Quick Notes button in the agency workspace header." }),
  },
  agency_custom_links: {
    name: t("agency.labs.flags.agency_custom_links.name", { defaultValue: "Custom menu links in the agency sidebar" }),
    desc: t("agency.labs.flags.agency_custom_links.desc", { defaultValue: "Show your Custom Menu Links in the agency sidebar (sub-account sidebars are not affected)." }),
  },
});

/** A flag's name in the person's language (`t` from useTranslation("settings")). */
export const labName = (flag, t = english) => LAB_TEXT(t)[flag.key]?.name || flag.key;
/** A flag's description in the person's language (`t` from useTranslation("settings")). */
export const labDesc = (flag, t = english) => LAB_TEXT(t)[flag.key]?.desc || "";

export function labEnabled(agency, key) {
  const flag = LAB_FLAGS.find((f) => f.key === key);
  const v = agency?.labs?.[key];
  return typeof v === "boolean" ? v : Boolean(flag?.default);
}
