import { vpsCallable } from "@/lib/vpsCallable";
import { toast } from "sonner";

import { lt } from "./libText.js";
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
  const ownerEmail = (form?.email || form?.owner_email || "").trim().toLowerCase();
  if (!subAccountId || !ownerEmail) return null;
  try {
    const res = await vpsCallable("assignSubAccountOwner")({
      accountId: subAccountId,
      email: ownerEmail,
      firstName: form.first_name || "",
      lastName: form.last_name || "",
      phoneNumber: form.phone || form.phone_number || "",
    });
    if (res.data?.isNew && res.data?.emailSent === false) {
      toast.warning(lt("subAccountOwner.email_not_sent", {}, "Owner login created, but the invite email couldn't be sent."));
      if (res.data?.tempPassword) {
        toast.info(
          lt("subAccountOwner.share_credentials", { email: ownerEmail, password: res.data.tempPassword }, "Share these credentials manually - Email: {{email}} / Password: {{password}}"),
          { duration: 15000 }
        );
      }
    } else if (res.data?.isNew) {
      toast.success(lt("subAccountOwner.created", { email: ownerEmail }, "Owner login created - sign-in details emailed to {{email}}."));
    }
    return res.data;
  } catch (ownerErr) {
    console.warn("Owner auto-assign failed:", ownerErr?.message);
    toast.warning(
      lt("subAccountOwner.failed", { error: ownerErr?.message || "" }, "Sub-account saved, but the owner login couldn't be set up: {{error}}")
    );
    return null;
  }
}

/** Prepares form data ensuring owner_email and email are aligned. */
export function prepareSubAccountDoc(form) {
  const cleanEmail = (form?.email || form?.owner_email || "").trim().toLowerCase();
  return {
    ...form,
    email: cleanEmail,
    owner_email: cleanEmail,
  };
}

/** Compatibility helper */
export function stripLegacyOwnerEmail(form) {
  return prepareSubAccountDoc(form);
}
