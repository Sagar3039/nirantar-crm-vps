/** Agency.labs flags. Each one is read by the agency Layout; add a flag here only together with the code that reads it. */
export const LAB_FLAGS = [
  { key: "agency_header_dialer", name: "Dialer in the agency header", desc: "Show the phone dialer in the agency workspace header. When off, browser calls cannot be placed or answered from agency pages (sub-account pages are not affected).", default: true },
  { key: "agency_quick_notes", name: "Quick Notes in the agency header", desc: "Show the Quick Notes button in the agency workspace header.", default: true },
  { key: "agency_custom_links", name: "Custom menu links in the agency sidebar", desc: "Show your Custom Menu Links in the agency sidebar (sub-account sidebars are not affected).", default: true },
];

export function labEnabled(agency, key) {
  const flag = LAB_FLAGS.find((f) => f.key === key);
  const v = agency?.labs?.[key];
  return typeof v === "boolean" ? v : Boolean(flag?.default);
}
