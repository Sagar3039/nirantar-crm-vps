/**
 * The Contacts list of a SMALL sub-account (the whole list is in the browser): search, filters and sort. Pure.
 * A large sub-account gets the same answers from the server (functions/src/contacts/listModel.js):
 * tests/contact-list-parity.test.js compares the two, so keep them in step.
 */
import { matchesSmartList } from "./smartListFilter.js";
import { assigneeLabel } from "./assignees.js";
import { compareByLastActivity, contactSortValue } from "./contactListModel.js";

const hasTag = (c, tag) => (c.tags || []).some((t) => String(t).toLowerCase() === tag.toLowerCase());

/**
 * spec: { search, status, listStatus, source, tag, hasPhone, hasEmail, conditions, list, listTag } (contactListQuery.js)
 */
export function filterContacts(contacts, spec, fieldCatalog) {
  const queryStr = String(spec.search || "").trim().toLowerCase();
  const conditions = spec.conditions?.groups?.some((g) => g.conditions?.length > 0) ? spec.conditions : null;
  return contacts.filter((c) => {
    if (spec.listStatus && c.status !== spec.listStatus) return false;
    if (spec.list && !matchesSmartList(c, spec.list, fieldCatalog)) return false;
    if (spec.listTag && !hasTag(c, spec.listTag)) return false;
    if (spec.status && spec.status !== "all" && c.status !== spec.status) return false;
    if (spec.source && spec.source !== "all" && c.source !== spec.source) return false;
    if (spec.tag && spec.tag !== "all" && !hasTag(c, spec.tag)) return false;
    if (spec.hasPhone && !c.phone) return false;
    if (spec.hasEmail && !c.email) return false;
    if (conditions && !matchesSmartList(c, { filters: conditions }, fieldCatalog)) return false;
    if (queryStr) {
      // Additional emails / phones (lists of the primary) are searched too, like the server (repo/contacts.js).
      const extraEmails = Array.isArray(c.additional_emails) ? c.additional_emails : [];
      const phones = [c.phone, ...(Array.isArray(c.additional_phones) ? c.additional_phones : [])];
      const corpus = [c.first_name || "", c.last_name || "", c.email || "", ...extraEmails, ...phones.map((p) => p || ""), c.company || "", c.job_title || "", (c.tags || []).join(" ")].join(" ").toLowerCase();
      if (!corpus.includes(queryStr)) {
        // "913 555 0100" also finds "(913) 555-0100": compare digits only when nothing but digits was typed.
        const digits = /^[\d\s()+.-]+$/.test(queryStr) ? queryStr.replace(/\D/g, "") : "";
        if (digits.length < 4 || !phones.some((p) => String(p || "").replace(/\D/g, "").includes(digits))) return false;
      }
    }
    return true;
  });
}

/** Sorted copy. Contacts with no activity yet go last in either direction. */
export function sortContacts(contacts, { sortField, sortDirection }, members) {
  return [...contacts].sort((a, b) => {
    if (sortField === "last_activity_at") return compareByLastActivity(a, b, sortDirection);
    const custom = typeof sortField === "string" && sortField.startsWith("custom.") ? sortField.slice(7) : null;
    let valA = (custom ? a.custom_fields?.[custom] : a[sortField]) ?? "";
    let valB = (custom ? b.custom_fields?.[custom] : b[sortField]) ?? "";
    if (Array.isArray(valA)) valA = valA.join(", ");
    if (Array.isArray(valB)) valB = valB.join(", ");
    if (sortField === "lead_score") {
      // The scoring backend writes `score`; older / manual records use `lead_score`.
      valA = Number(a.lead_score ?? a.score ?? 0) || 0;
      valB = Number(b.lead_score ?? b.score ?? 0) || 0;
    } else if (sortField === "assigned_to") {
      valA = assigneeLabel(a.assigned_to, members).toLowerCase();
      valB = assigneeLabel(b.assigned_to, members).toLowerCase();
    } else if (sortField === "name") {
      valA = `${a.first_name || ""} ${a.last_name || ""}`.trim().toLowerCase();
      valB = `${b.first_name || ""} ${b.last_name || ""}`.trim().toLowerCase();
    } else if (sortField === "dnd" || sortField === "linkedin_url" || sortField === "opportunity_value") {
      valA = contactSortValue(a, sortField) ?? "";
      valB = contactSortValue(b, sortField) ?? "";
    } else if (typeof valA === "string") {
      valA = valA.toLowerCase();
      valB = String(valB).toLowerCase();
    }
    if (valA < valB) return sortDirection === "asc" ? -1 : 1;
    if (valA > valB) return sortDirection === "asc" ? 1 : -1;
    return 0;
  });
}
