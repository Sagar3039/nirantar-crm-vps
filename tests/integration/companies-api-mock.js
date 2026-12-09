// In-memory companies for companies-list.integration.mjs (stands in for @/lib/contactsApi and @/lib/contactsWrite).
export const db = { companies: [], deleted: [] };
export async function pgListCompanies() { return db.companies.map((c) => ({ ...c })); }
export async function pgGetContact() { return null; }
export async function deleteCompany(_accountId, id) { db.deleted.push(id); db.companies = db.companies.filter((c) => c.id !== id); }
export async function createCompany() { return { id: `new${db.companies.length}` }; }
export async function updateCompany() {}
export async function updateContact() {}
export async function linkContactToCompany() {}
export const writesToPostgres = () => true;
