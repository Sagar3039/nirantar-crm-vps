// In-memory companies for companies-list.integration.mjs (stands in for @/lib/contactsApi and @/lib/contactsWrite).
export const db = { companies: [], deleted: [], lists: [], created: [], updated: [], failCreate: false };
// Saved company lists: /records/CompanyList
export async function pgRequest(method, path, { body } = {}) {
  const id = path.split("/records/CompanyList")[1]?.slice(1) || null;
  if (method === "GET") return { records: db.lists.map((l) => ({ ...l })) };
  if (method === "POST") { const record = { id: `l${db.lists.length + 1}`, ...body.record }; db.lists.push(record); return { record }; }
  const at = db.lists.findIndex((l) => l.id === id);
  if (method === "PATCH") { db.lists[at] = { ...db.lists[at], ...body.patch }; return { record: { ...db.lists[at] } }; }
  db.lists.splice(at, 1);
  return { ok: true };
}
export async function pgListCompanies() { return db.companies.map((c) => ({ ...c })); }
export async function pgGetContact() { return null; }
export async function deleteCompany(_accountId, id) { db.deleted.push(id); db.companies = db.companies.filter((c) => c.id !== id); }
export async function createCompany(_accountId, input) { if (db.failCreate) throw new Error("No room"); db.created.push(input); return { id: `new${db.companies.length}` }; }
export async function updateCompany(_accountId, id, input) { db.updated.push({ id, ...input }); }
export async function updateContact() {}
export async function linkContactToCompany() {}
export const writesToPostgres = () => true;
