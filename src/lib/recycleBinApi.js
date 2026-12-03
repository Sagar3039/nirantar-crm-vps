/**
 * Contacts > Recycle Bin: the bulk job types of the Recycle Bin (Bulk Actions tab labels). The calls themselves are the
 * VPS API through src/lib/contactsWrite.js (listRecycleBin, recycleBinSummary, restoreContacts, purgeContacts,
 * startRecycleBinJob); Firebase-zero: the bulkJobs callable path is gone.
 */
export const RECYCLE_BIN_JOB_TYPES = ["contacts_restore", "contacts_purge", "contacts_bin_empty"];
