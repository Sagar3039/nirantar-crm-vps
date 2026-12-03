/**
 * The second line of a contact's header (conversation header, contact page header) - pure, unit-tested in
 * tests/conversation-inbox-ux.test.js. The owner: "full name, then below the company info; we definitely don't need
 * phone/email over there". So: line 1 the full name, line 2 "Company · Job title" (either one alone when only one is
 * known), and nothing when neither is. Phone and email live in the contact details panel.
 */
const text = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : typeof v === "object" ? String(v.name || "").trim() : String(v).trim());

export function contactCompanyName(contact) {
  if (!contact) return "";
  return text(contact.company) || text(contact.company_name) || text(contact.business_name);
}

export function contactHeaderSubline(contact) {
  if (!contact) return "";
  const company = contactCompanyName(contact);
  const title = text(contact.job_title) || text(contact.title_role) || text(contact.position);
  return [company, title].filter(Boolean).join(" · ");
}
