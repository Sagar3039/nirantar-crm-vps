/**
 * THE data-access module for contact and company writes. Every page writes contacts / companies through these
 * functions, never with addDoc / updateDoc / deleteDoc on "Contact" / "Company" itself: a sub-account the feature flag
 * moves to PostgreSQL (contactsApiModel.contactsBackendFor, VITE_CONTACTS_BACKEND=postgres) writes to the VPS API,
 * every other one to Firestore exactly as before.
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
import { arrayRemove, arrayUnion, doc, updateDoc } from "firebase/firestore";
import { db, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { _addDoc, _deleteDoc, _updateDoc } from "@/lib/firestoreCrud";
import * as api from "@/lib/contactsApi";
import { contactsBackendFor } from "@/lib/contactsApiModel";
import { createContactsWriter, pgWriter } from "@/lib/contactsWriteModel";
import { mergeContacts as fsMergeContacts } from "@/lib/crmApi";
import { startContactsJob as fsStartContactsJob, startTagJob as fsStartTagJob } from "@/lib/bulkActions";
import * as fsBin from "@/lib/recycleBinApi";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
const bulkJobs = async (data) => (await httpsCallable(functions, "bulkJobs")(data)).data;
const IMPORT_PREFIX = { contacts: "import", companies: "company_import" };

const firestore = {
  createContact: (_accountId, data) => _addDoc("Contact", data),
  updateContact: (_accountId, id, patch) => _updateDoc("Contact", id, patch),
  deleteContact: (_accountId, id) => _deleteDoc("Contact", id),
  async changeContactTags(_accountId, id, { add = [], remove = [] } = {}) {
    const ref = doc(db, "Contact", id);
    if (remove.length) await updateDoc(ref, { tags: arrayRemove(...remove) });
    if (add.length) await updateDoc(ref, { tags: arrayUnion(...add) });
    return null;
  },
  createCompany: (_accountId, data) => _addDoc("Company", data),
  updateCompany: (_accountId, id, patch) => _updateDoc("Company", id, patch),
  deleteCompany: (_accountId, id) => _deleteDoc("Company", id),
  mergeContacts: (args) => fsMergeContacts(args),
  startContactsJob: (args) => fsStartContactsJob(args),
  startTagJob: (args) => fsStartTagJob(args),
  listRecycleBin: (args) => fsBin.listRecycleBin(args),
  recycleBinSummary: (accountId) => fsBin.recycleBinSummary(accountId),
  restoreContacts: (accountId, ids) => fsBin.restoreContacts(accountId, ids),
  purgeContacts: (accountId, ids) => fsBin.purgeContacts(accountId, ids),
  startRecycleBinJob: (args) => fsBin.startRecycleBinJob(args),
  importTransport(accountId, kind) {
    const prefix = IMPORT_PREFIX[kind];
    return {
      start: (start) => bulkJobs({ action: `${prefix}_start`, accountId, ...start }),
      rows: (actionId, part, rows) => bulkJobs({ action: `${prefix}_rows`, accountId, actionId, part, rows }),
      commit: (actionId, parts, extra = {}) => bulkJobs({ action: `${prefix}_commit`, accountId, actionId, parts, ...extra }),
      cancel: (actionId) => httpsCallable(functions, "controlBulkAction")({ accountId, actionId, op: "cancel" }).then((r) => r.data),
    };
  },
};

const writer = createContactsWriter({
  backendFor: (accountId) => contactsBackendFor(accountId, env),
  firestore,
  postgres: pgWriter(api),
});

export const {
  createContact, updateContact, deleteContact, changeContactTags,
  createCompany, updateCompany, deleteCompany,
  mergeContacts, startContactsJob, startTagJob,
  listRecycleBin, recycleBinSummary, restoreContacts, purgeContacts, startRecycleBinJob,
  importTransport,
} = writer;

export const writesToPostgres = (accountId) => contactsBackendFor(accountId, env) === "postgres";

/**
 * Links a contact to a company (or unlinks it with company = null): company_id and the company name on the contact.
 * On PostgreSQL the API keeps the name in step with renames itself.
 */
export function linkContactToCompany(accountId, contactId, company, extra = {}) {
  return updateContact(accountId, contactId, company
    ? { company_id: company.id || null, company: company.name || company.company || "", ...extra }
    : { company_id: null, ...extra });
}
