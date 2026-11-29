/**
 * The document actions shared by the list's row menu, the detail drawer, the editor header and the contact page:
 * remind, copy signing link, download PDF, void (with a reason), delete, duplicate, save as template. Each one shows
 * its own confirmation / toast and resolves a small result.
 */
import { toast } from "sonner";
import { confirmAction, promptText } from "@/components/app/confirm";
import {
  canDeleteDocument, canVoidDocument, duplicateDocumentData, templateFromDocument, pendingSigners,
} from "./manageModel";
import {
  remindDocument, voidDocument, copySigningLink, downloadDocumentPdf, deleteDocumentRecord, createDocument, createTemplate,
  errorMessage,
} from "./documentsData";

export async function remindAction({ accountId, doc, recipient = null }) {
  const id = toast.loading(recipient ? `Reminding ${recipient.name || "recipient"}…` : "Sending reminders…");
  try {
    const res = await remindDocument({ accountId, documentId: doc.id, recipientId: recipient?.id || null });
    const n = Number(res?.reminded);
    const failed = Array.isArray(res?.failed) ? res.failed : [];
    if (failed.length) {
      // The reminder didn't reach them: the reason, not "Reminder sent".
      const who = failed.map((f) => f.name || "the recipient").join(", ");
      toast.error(`Reminder not delivered to ${who}. ${failed[0].error || ""}`.trim(), { id, duration: 12000 });
      return false;
    }
    toast.success(
      recipient ? `Reminder sent to ${recipient.name || "the recipient"}.`
        : Number.isFinite(n) ? (n ? `Reminder sent to ${n} recipient${n === 1 ? "" : "s"}.` : "Nobody needs a reminder right now.")
        : "Reminders sent.",
      { id }
    );
    return true;
  } catch (err) {
    toast.error(errorMessage(err, "Could not send the reminder."), { id });
    return false;
  }
}

/**
 * Copies a recipient's signing link (the link is new: older links for them stop working). Without a recipient, the
 * one person whose turn it is is used; resolves "pick" when there are several, so the caller can show them.
 */
export async function copyLinkAction({ accountId, doc, recipient = null }) {
  let target = recipient;
  if (!target) {
    const current = pendingSigners(doc, { onlyCurrent: true });
    if (!current.length) { toast.info("Everyone has already signed or declined."); return "none"; }
    if (current.length > 1) return "pick";
    [target] = current;
  }
  try {
    const { url, copied } = await copySigningLink({ accountId, documentId: doc.id, recipientId: target.id });
    if (copied) {
      toast.success(`Signing link for ${target.name || "the recipient"} copied. Older links for them no longer work.`);
    } else {
      await promptText({
        title: "Signing link",
        description: `Copy this link for ${target.name || "the recipient"}. Anyone with it can sign as them, so share it only with them.`,
        label: "Link",
        defaultValue: url,
        inputType: "url",
        confirmText: "Done",
        required: false,
      });
    }
    return "copied";
  } catch (err) {
    toast.error(errorMessage(err, "Could not get the signing link."));
    return "error";
  }
}

export async function downloadAction({ accountId, doc }) {
  const id = toast.loading("Preparing the PDF…");
  try {
    await downloadDocumentPdf(accountId, doc);
    toast.success("PDF downloaded", { id });
    return true;
  } catch (err) {
    console.error("PDF export failed:", err);
    toast.error(err?.message && !String(err.message).includes("Failed to fetch") ? err.message : "Could not create the PDF. Please try again.", { id });
    return false;
  }
}

export async function voidAction({ accountId, doc }) {
  if (!canVoidDocument(doc)) return false;
  const reason = await promptText({
    title: "Void this document?",
    description: "Recipients can no longer open or sign it, and signatures already given are cancelled. This can't be undone.",
    label: "Reason (recipients see this)",
    placeholder: "e.g. Terms changed, a new version is on its way",
    confirmText: "Void Document",
    tone: "danger",
  });
  if (!reason) return false;
  const id = toast.loading("Voiding…");
  try {
    await voidDocument({ accountId, documentId: doc.id, reason: reason.slice(0, 500) });
    toast.success("Document voided", { id });
    return true;
  } catch (err) {
    toast.error(errorMessage(err, "Could not void the document."), { id });
    return false;
  }
}

export async function deleteAction({ doc }) {
  if (!canDeleteDocument(doc)) return false;
  const ok = await confirmAction({
    title: `Delete "${doc.name || "Untitled document"}"?`,
    description: doc.status === "voided" ? "The voided document and its history are removed for good." : "The draft is removed for good.",
    confirmText: "Delete Document",
  });
  if (!ok) return false;
  try {
    await deleteDocumentRecord(doc.id, doc.sub_account_id);
    toast.success("Document deleted");
    return true;
  } catch (err) {
    toast.error(errorMessage(err, "Could not delete the document."));
    return false;
  }
}

/** Resolves the new draft's id, or null. */
export async function duplicateAction({ doc, uid }) {
  try {
    const id = await createDocument(duplicateDocumentData(doc, { uid }));
    toast.success("Copy created as a draft");
    return id;
  } catch (err) {
    toast.error(errorMessage(err, "Could not duplicate the document."));
    return null;
  }
}

/** Resolves the new template's id, or null. */
export async function saveAsTemplateAction({ doc, uid }) {
  try {
    const id = await createTemplate(templateFromDocument(doc, { uid }));
    toast.success("Saved as a template");
    return id;
  } catch (err) {
    toast.error(errorMessage(err, "Could not save the template."));
    return null;
  }
}
