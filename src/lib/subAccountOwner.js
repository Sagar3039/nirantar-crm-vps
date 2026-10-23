import { functions } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";
import { toast } from "sonner";

/**
 * GoHighLevel-style owner auto-assign: the Email entered on the sub-account
 * create/edit form becomes a sub_account_admin login for exactly that
 * location. The server (assignSubAccountOwner) creates the Auth user with a
 * password and emails the credentials, so the owner can actually sign in.
 *
 * Safe to call on every create AND edit - the callable is idempotent.
 * Never throws: a failure warns but must not roll back the saved sub-account.
 */
export async function assignSubAccountOwnerAfterSave(subAccountId, form) {
  const ownerEmail = (form?.email || "").trim();
  if (!subAccountId || !ownerEmail) return null;
  try {
    const res = await httpsCallable(functions, "assignSubAccountOwner")({
      accountId: subAccountId,
      email: ownerEmail,
      firstName: form.first_name || "",
      lastName: form.last_name || "",
    });
    if (res.data?.isNew && res.data?.emailSent === false) {
      toast.warning("Owner login created, but the invite email couldn't be sent.");
      if (res.data?.tempPassword) {
        toast.info(
          `Share these credentials manually - Email: ${ownerEmail} / Password: ${res.data.tempPassword}`,
          { duration: 15000 }
        );
      }
    } else if (res.data?.isNew) {
      toast.success(`Owner login created - sign-in details emailed to ${ownerEmail}.`);
    }
    return res.data;
  } catch (ownerErr) {
    console.warn("Owner auto-assign failed:", ownerErr?.message);
    toast.warning(
      "Sub-account saved, but the owner login couldn't be set up: " + (ownerErr?.message || "")
    );
    return null;
  }
}

/** The legacy owner_email field is dead - strip it so old values never resurrect. */
export function stripLegacyOwnerEmail(form) {
  const { owner_email: _dropped, ...rest } = form || {};
  return rest;
}
