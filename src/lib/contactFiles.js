/**
 * A contact's uploaded files and saved links (account records "ContactFile"), shared by the contact page and the
 * right-rail Documents panel (components/conversations/railPanels/DocumentsPanel.jsx) so both read and write them the
 * same way:
 *   list   GET  /accounts/:a/records/ContactFile?where={"contact_id"}&limit=   (newest first; e-sign documents left out)
 *   add    a file goes to the VPS file store (accounts/<id>/contacts/<contact>/...), then the record, then a timeline
 *          entry "Document Added: <title>" (saved in English, like every activity)
 *   delete the record (the stored file stays in the file store: there is no delete route for it yet)
 * Errors the person can fix are thrown with `reason`, a key under contacts:detail.page.documents.
 */
import { pgUploadFile } from "@/lib/marketingApi";
import { vpsAdd, vpsDelete, vpsRequest } from "@/lib/vpsRecords";
import { isSignDocument } from "@/components/documents/manage/manageModel";

const enc = encodeURIComponent;

/** Biggest file accepted (bytes). */
export const CONTACT_FILE_MAX = 25 * 1024 * 1024;

/** Categories: the value saved on the record (English) and its key under contacts:detail.page.documents.categories. */
export const DOC_CATEGORIES = [["Contract", "contract"], ["Proposal", "proposal"], ["Invoice", "invoice"], ["ID Verification", "id_verification"], ["Other", "other"]];

const reasonError = (reason) => Object.assign(new Error(reason), { reason });

/** The contact's files and links, newest first, at most `limit` (server-side filter, so large accounts stay fast). */
export async function listContactFiles(accountId, contactId, limit = 200) {
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/records/ContactFile`, { query: { where: JSON.stringify({ contact_id: contactId }), limit } });
  // E-signature documents share the collection; they are listed with the contracts instead.
  return (r.records || []).filter((d) => !isSignDocument(d));
}

/**
 * Checks and saves a file or a link for the contact. -> the saved record
 * input: { mode: "file" | "link", file, url, title, category, notes }
 * ctx:   { contactName, agencyId, uploadedBy, ownerEmail, onProgress }
 */
export async function addContactFile(accountId, contactId, input, ctx = {}) {
  const { mode = "file", file = null, category = "Other" } = input;
  if (mode === "file" && !file) throw reasonError("choose_file");
  if (mode === "file" && file.size > CONTACT_FILE_MAX) throw reasonError("too_big");
  let link = String(input.url || "").trim();
  if (mode === "link") {
    if (!link) throw reasonError("paste_link");
    if (!/^https?:\/\//i.test(link)) link = `https://${link}`;
    try { new URL(link); } catch { throw reasonError("bad_link"); }
  }
  const title = String(input.title || "").trim() || (mode === "file" ? file.name : "");
  if (!title) throw reasonError("need_title");

  let fileMeta = {};
  try {
    if (mode === "file") {
      const up = await pgUploadFile(accountId, `contacts/${contactId}`, file, ctx.onProgress);
      link = up.signed_url || up.url;
      fileMeta = { storage_path: up.path, vps_file: true, file_name: file.name, size_bytes: up.size ?? file.size, content_type: up.content_type || file.type || null };
    }
    const payload = {
      title, category, url: link, source: mode, ...fileMeta,
      notes: String(input.notes || "").trim(),
      contact_id: contactId, contact_name: ctx.contactName || "",
      sub_account_id: accountId, agency_id: ctx.agencyId || null,
      uploaded_by: ctx.uploadedBy || null,
      created_date: new Date().toISOString(),
    };
    const created = await vpsAdd(accountId, "ContactFile", payload);
    await vpsAdd(accountId, "Activity", {
      type: "document",
      // saved activity: stays in English whatever the interface language
      title: `Document Added: ${payload.title}`, // i18n-ignore
      description: `Category: ${payload.category}.${payload.notes ? ` Notes: ${payload.notes}` : ""}`, // i18n-ignore
      contact_id: contactId, sub_account_id: accountId,
      owner_email: ctx.ownerEmail || ctx.uploadedBy || "system",
      created_date: new Date().toISOString(),
    }).catch(() => null);
    return { ...payload, ...created };
  } catch (err) {
    console.error("Failed to add document:", err);
    const code = String(err?.code || "");
    throw Object.assign(err, { reason: code.includes("unauthorized") || code.includes("permission") ? "no_permission" : code.includes("quota") ? "quota" : "save_failed" });
  }
}

/** Removes the record (the stored file itself stays: the file store has no delete route yet). */
export const deleteContactFile = (accountId, id) => vpsDelete(accountId, "ContactFile", id);
