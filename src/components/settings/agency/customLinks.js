/**
 * Custom Menu Links (Agency.custom_menu_links), shared by the agency and sub-account sidebars.
 * Link shape: { id, label, url, open_mode: "new_tab" | "iframe", show_in: "agency" | "sub_accounts" | "both", sub_account_ids: [] }
 */

/** Links that belong in the agency sidebar. */
export function agencyMenuLinks(agency) {
  const links = Array.isArray(agency?.custom_menu_links) ? agency.custom_menu_links : [];
  return links.filter((l) => l?.id && l?.url && (l.show_in === "agency" || l.show_in === "both"));
}

/** Links that belong in a given sub-account's sidebar (empty sub_account_ids = every sub-account). */
export function subAccountMenuLinks(agency, accountId) {
  const links = Array.isArray(agency?.custom_menu_links) ? agency.custom_menu_links : [];
  return links.filter((l) => {
    if (!l?.id || !l?.url) return false;
    if (l.show_in !== "sub_accounts" && l.show_in !== "both") return false;
    const ids = Array.isArray(l.sub_account_ids) ? l.sub_account_ids : [];
    return ids.length === 0 || ids.includes(accountId);
  });
}

/** In-app path for an embedded (iframe) link. */
export function customLinkPath(link, accountId) {
  return accountId ? `/account/${accountId}/custom/${link.id}` : `/custom/${link.id}`;
}

/** Only http(s) URLs may be stored or opened. */
export function isSafeUrl(url) {
  try {
    const u = new URL(String(url || ""));
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}
