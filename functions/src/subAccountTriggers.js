const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { provisionSubAccountOwnerInternal } = require("./auth");

/**
 * Raw handler exported for direct unit testing.
 */
async function handleSubAccountWrite(accountId, after) {
  if (!after) return; // Document was deleted

  // Only the owner e-mail the agency assigned creates a login - never the business contact e-mail
  // (before, typing a client's business e-mail silently created an admin login for it).
  const ownerEmail = (after.owner_email || "").trim().toLowerCase();

  // If owner email is present and owner_uid has not been stamped yet
  if (ownerEmail && !after.owner_uid && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    try {
      await provisionSubAccountOwnerInternal(accountId, ownerEmail, {
        firstName: after.first_name,
        lastName: after.last_name,
        phoneNumber: after.phone,
        agencyId: after.agency_id,
      });
    } catch (err) {
      console.error(`[subAccountOnWrite] Failed to auto-provision owner for sub-account ${accountId}:`, err);
    }
  }
}

/**
 * Database-level safety net:
 * Whenever a SubAccount is written (created or updated) with an email
 * or owner_email but lacks an owner_uid, automatically provision the
 * owner login/account in the database and stamp owner_uid on the document.
 */
const subAccountOnWrite = onDocumentWritten(
  { document: "SubAccount/{accountId}", retry: false },
  async (event) => {
    const after = event.data?.after?.data();
    const accountId = event.params?.accountId;
    await handleSubAccountWrite(accountId, after);
  }
);

module.exports = {
  subAccountOnWrite,
  handleSubAccountWrite,
};
