/**
 * THE data-access module for contact and company writes. Every page writes contacts / companies through these
 * functions. Firebase-zero (docs/vps/FIREBASE_ZERO.md): every sub-account is on the VPS, so every write goes to the VPS
 * API (contactsWriteModel.pgWriter); there is no Firestore path any more.
 *
 *   createContact(accountId, data) -> { id, ... }          updateContact(accountId, id, patch)   (dotted
 *   deleteContact(accountId, id)  (Recycle Bin)            custom_fields.<id> / dnd_settings.<k> keys merge)
 *   changeContactTags(accountId, id, { add, remove })      only these tags (tags added elsewhere stay)
 *   createCompany / updateCompany / deleteCompany(accountId, ...)
 *   linkContactToCompany(accountId, contactId, company | null)
 *   mergeContacts({ accountId, primaryId, duplicateIds, fieldChoices })
 *   startContactsJob({ accountId, op, contactIds, params, origin, schedule }), startTagJob({ accountId, op, ... })
 *   listRecycleBin / recycleBinSummary / restoreContacts / purgeContacts / startRecycleBinJob
 *   importTransport(accountId, "contacts" | "companies")   start / rows / commit / cancel of a file import
 * Router and PostgreSQL side: contactsWriteModel.js (pure, tested in tests/contacts-write.test.js).
 */
import * as api from "@/lib/contactsApi";
import { createContactsWriter, pgWriter } from "@/lib/contactsWriteModel";

const writer = createContactsWriter({
  backendFor: () => "postgres",
  firestore: null,
  postgres: pgWriter(api),
});

export const {
  createContact, updateContact, deleteContact, changeContactTags,
  createCompany, updateCompany, deleteCompany,
  mergeContacts, startContactsJob, startTagJob,
  listRecycleBin, recycleBinSummary, restoreContacts, purgeContacts, startRecycleBinJob,
  importTransport,
} = writer;

/** Kept for the callers: every sub-account writes to PostgreSQL now. */
export const writesToPostgres = () => true;

/**
 * Links a contact to a company (or unlinks it with company = null): company_id and the company name on the contact.
 * On PostgreSQL the API keeps the name in step with renames itself.
 */
export function linkContactToCompany(accountId, contactId, company, extra = {}) {
  return updateContact(accountId, contactId, company
    ? { company_id: company.id || null, company: company.name || company.company || "", ...extra }
    : { company_id: null, ...extra });
}
