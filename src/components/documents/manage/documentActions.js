/**
 * The document actions shared by the list's row menu, the detail drawer, the editor header and the contact page:
 * remind, copy signing link, download PDF, void (with a reason), delete, duplicate, save as template. Each one shows
 * its own confirmation / toast and resolves a small result.
 */
import { toast } from "sonner";
import { t as tr } from "@/i18n";
import { confirmAction, promptText } from "@/components/app/confirm";
import {
  canDeleteDocument, canVoidDocument, duplicateDocumentData, templateFromDocument, pendingSigners,
} from "./manageModel";
import {
  remindDocument, voidDocument, copySigningLink, downloadDocumentPdf, deleteDocumentRecord, createDocument, createTemplate,
  errorMessage,
} from "./documentsData";

export async function remindAction({ accountId, doc, recipient = null }) {
  const id = toast.loading(recipient ? tr("documents:manage.actions.reminding", { name: recipient.name || tr("documents:manage.actions.recipient") }) : tr("documents:manage.actions.sendingReminders"));
  try {
    const res = await remindDocument({ accountId, documentId: doc.id, recipientId: recipient?.id || null });
    const n = Number(res?.reminded);
    const failed = Array.isArray(res?.failed) ? res.failed : [];
    if (failed.length) {
      // The reminder didn't reach them: the reason, not "Reminder sent".
      const who = failed.map((f) => f.name || tr("documents:manage.actions.theRecipient")).join(", ");
      toast.error(`${tr("documents:manage.actions.notDelivered", { who })} ${failed[0].error || ""}`.trim(), { id, duration: 12000 });
      return false;
    }
    toast.success(
      recipient ? tr("documents:manage.actions.remindedOne", { name: recipient.name || tr("documents:manage.actions.theRecipient") })
        : Number.isFinite(n) ? (n ? tr("documents:manage.actions.remindedN", { count: n }) : tr("documents:manage.actions.nobodyToRemind"))
        : tr("documents:manage.actions.remindersSent"),
      { id }
    );
    return true;
  } catch (err) {
    toast.error(errorMessage(err, tr("documents:manage.actions.remindFailed")), { id });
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
    if (!current.length) { toast.info(tr("documents:manage.actions.allDone")); return "none"; }
    if (current.length > 1) return "pick";
    [target] = current;
  }
  try {
    const { url, copied } = await copySigningLink({ accountId, documentId: doc.id, recipientId: target.id });
    if (copied) {
      toast.success(tr("documents:manage.actions.linkCopied", { name: target.name || tr("documents:manage.actions.theRecipient") }));
    } else {
      await promptText({
        title: tr("documents:manage.actions.linkTitle"),
        description: tr("documents:manage.actions.linkBody", { name: target.name || tr("documents:manage.actions.theRecipient") }),
        label: tr("documents:manage.actions.link"),
        defaultValue: url,
        inputType: "url",
        confirmText: tr("common:actions.done"),
        required: false,
      });
    }
    return "copied";
  } catch (err) {
    toast.error(errorMessage(err, tr("documents:manage.actions.linkFailed")));
    return "error";
  }
}

export async function downloadAction({ accountId, doc }) {
  const id = toast.loading(tr("documents:manage.actions.pdfPreparing"));
  try {
    await downloadDocumentPdf(accountId, doc);
    toast.success(tr("documents:manage.actions.pdfDone"), { id });
    return true;
  } catch (err) {
    console.error("PDF export failed:", err);
    toast.error(err?.message && !String(err.message).includes("Failed to fetch") ? err.message : tr("documents:manage.actions.pdfFailed"), { id });
    return false;
  }
}

export async function voidAction({ accountId, doc }) {
  if (!canVoidDocument(doc)) return false;
  const reason = await promptText({
    title: tr("documents:manage.actions.voidTitle"),
    description: tr("documents:manage.actions.voidBody"),
    label: tr("documents:manage.actions.voidReason"),
    placeholder: tr("documents:manage.actions.voidPlaceholder"),
    confirmText: tr("documents:manage.actions.voidConfirm"),
    tone: "danger",
  });
  if (!reason) return false;
  const id = toast.loading(tr("documents:manage.actions.voiding"));
  try {
    await voidDocument({ accountId, documentId: doc.id, reason: reason.slice(0, 500) });
    toast.success(tr("documents:manage.actions.voided"), { id });
    return true;
  } catch (err) {
    toast.error(errorMessage(err, tr("documents:manage.actions.voidFailed")), { id });
    return false;
  }
}

export async function deleteAction({ doc }) {
  if (!canDeleteDocument(doc)) return false;
  const ok = await confirmAction({
    title: tr("documents:manage.actions.deleteTitle", { name: doc.name || tr("documents:manage.untitled") }),
    description: doc.status === "voided" ? tr("documents:manage.actions.deleteVoided") : tr("documents:manage.actions.deleteDraft"),
    confirmText: tr("documents:manage.actions.deleteConfirm"),
  });
  if (!ok) return false;
  try {
    await deleteDocumentRecord(doc.id, doc.sub_account_id);
    toast.success(tr("documents:manage.actions.deleted"));
    return true;
  } catch (err) {
    toast.error(errorMessage(err, tr("documents:manage.actions.deleteFailed")));
    return false;
  }
}

/** Resolves the new draft's id, or null. */
export async function duplicateAction({ doc, uid }) {
  try {
    const id = await createDocument(duplicateDocumentData(doc, { uid }));
    toast.success(tr("documents:manage.actions.duplicated"));
    return id;
  } catch (err) {
    toast.error(errorMessage(err, tr("documents:manage.actions.duplicateFailed")));
    return null;
  }
}

/** Resolves the new template's id, or null. */
export async function saveAsTemplateAction({ doc, uid }) {
  try {
    const id = await createTemplate(templateFromDocument(doc, { uid }));
    toast.success(tr("documents:manage.actions.templated"));
    return id;
  } catch (err) {
    toast.error(errorMessage(err, tr("documents:manage.actions.templateFailed")));
    return null;
  }
}
