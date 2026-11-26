/**
 * Files attached to a bulk email: what the email services accept, and reading them once for a whole job.
 * src/lib/emailAttachmentModel.js mirrors the rules for the browser.
 *
 *   AWS SES   refuses 90 file extensions (programs, scripts, shortcuts...) and messages over 40 MB after base64 (v2 API,
 *             which sesProvider uses). We keep bulk mail to 10 MB of files in total (13.3 MB once encoded): the same
 *             limit as one-to-one email (conversations/helpers.cleanAttachments) and workflow email.
 *   Outlook   a connected Microsoft mailbox takes at most 3 MB of attachments per message (mailbox.js, Graph sendMail).
 *   Gmail     the media upload endpoint takes far more than 10 MB.
 *
 * Every file is a Media Storage file (accounts/{sub}/media/...) or a conversation file (accounts/{sub}/conversations/...)
 * of the job's own sub-account; only those paths are ever downloaded.
 */

const MB = 1024 * 1024;
const MAX_EMAIL_ATTACHMENTS = 5;
const MAX_EMAIL_ATTACHMENT_BYTES = 10 * MB;
const OUTLOOK_ATTACHMENT_BYTES = 3 * MB;

/** docs.aws.amazon.com/ses/latest/dg/attachments.html "SES unsupported attachment types" (checked 2026-11-26). */
const SES_BLOCKED_EXTENSIONS = new Set([
  "ade", "adp", "app", "asp", "bas", "bat", "cer", "chm", "cmd", "com", "cpl", "crt", "csh", "der", "exe", "fxp", "gadget", "hlp",
  "hta", "inf", "ins", "isp", "its", "js", "jse", "ksh", "lib", "lnk", "mad", "maf", "mag", "mam", "maq", "mar", "mas", "mat",
  "mau", "mav", "maw", "mda", "mdb", "mde", "mdt", "mdw", "mdz", "msc", "msh", "msh1", "msh2", "mshxml", "msh1xml", "msh2xml",
  "msi", "msp", "mst", "ops", "pcd", "pif", "plg", "prf", "prg", "reg", "scf", "scr", "sct", "shb", "shs", "sys", "ps1",
  "ps1xml", "ps2", "ps2xml", "psc1", "psc2", "tmp", "url", "vb", "vbe", "vbs", "vps", "vsmacros", "vss", "vst", "vsw", "vxd",
  "ws", "wsc", "wsf", "wsh", "xnk",
]);

const extOf = (name) => {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name || "").trim());
  return m ? m[1].toLowerCase() : "";
};

/** Would the email services refuse a file with this name? */
const isBlockedName = (name) => SES_BLOCKED_EXTENSIONS.has(extOf(name));

/** The most a message may carry: 3 MB through Outlook, 10 MB everywhere else. */
const attachmentLimitFor = (mailboxProvider) => (mailboxProvider === "microsoft" ? OUTLOOK_ATTACHMENT_BYTES : MAX_EMAIL_ATTACHMENT_BYTES);

const mb = (n) => `${Math.round((n / MB) * 10) / 10} MB`;

/**
 * Checks a job's files: [] when fine, else plain sentences. files: [{ name, size }].
 * mailboxProvider: "google" | "microsoft" | null (the workspace's email account).
 */
function attachmentProblems(files, mailboxProvider = null) {
  const list = Array.isArray(files) ? files : [];
  const out = [];
  if (list.length > MAX_EMAIL_ATTACHMENTS) out.push(`Attach at most ${MAX_EMAIL_ATTACHMENTS} files.`);
  for (const f of list) {
    if (isBlockedName(f.name)) out.push(`Email services refuse .${extOf(f.name)} files ("${f.name}"). Zip it or share it as a link.`);
  }
  const total = list.reduce((n, f) => n + (Number(f.size) || 0), 0);
  const limit = attachmentLimitFor(mailboxProvider);
  if (total > limit) {
    out.push(mailboxProvider === "microsoft"
      ? `Outlook mailboxes take up to 3 MB of attachments per email; these add up to ${mb(total)}. Remove a file or send from your workspace's email.`
      : `Attachments are limited to 10 MB in total; these add up to ${mb(total)}. Remove a file or share it as a link.`);
  }
  return out;
}

const deps = {
  download: async (path) => {
    const [data] = await require("./admin").admin.storage().bucket().file(path).download();
    return data;
  },
};

/** Is this object one of the sub-account's own Media Storage / conversation files? */
function ownPath(accountId, path) {
  const p = String(path || "");
  if (!accountId || !p || p.includes("..")) return false;
  return p.startsWith(`accounts/${accountId}/media/`) || p.startsWith(`accounts/${accountId}/conversations/`);
}

/**
 * Reads the files: [{ filename, content_type, data }] (what sesProvider / sendFromMailbox take). Throws an Error with
 * `missing: true` when a file is gone from storage (deleted from Media Storage after the job was made).
 */
async function loadAttachments(files, accountId) {
  const out = [];
  let bytes = 0;
  for (const f of files || []) {
    if (!ownPath(accountId, f.path)) {
      const e = new Error(`The attached file "${f.name}" is not in this sub-account's Media Storage any more.`);
      e.missing = true;
      throw e;
    }
    let data;
    try {
      data = await deps.download(f.path);
    } catch (err) {
      const gone = err?.code === 404 || /no such object|not found|404/i.test(String(err?.message || ""));
      const e = new Error(gone
        ? `The attached file "${f.name}" was deleted from Media Storage, so the rest can't be sent with it. Cancel this bulk action and start a new one without it.`
        : `Could not read the attached file "${f.name}" (${err?.message || "storage error"}).`);
      e.missing = gone;
      throw e;
    }
    bytes += data.length;
    if (bytes > MAX_EMAIL_ATTACHMENT_BYTES) {
      const e = new Error("The attached files are now larger than 10 MB in total, so they can't be sent. Cancel this bulk action and start a new one with smaller files.");
      e.missing = true;
      throw e;
    }
    out.push({ filename: f.name, content_type: f.content_type || "application/octet-stream", data });
  }
  return out;
}

module.exports = {
  deps, MAX_EMAIL_ATTACHMENTS, MAX_EMAIL_ATTACHMENT_BYTES, OUTLOOK_ATTACHMENT_BYTES, SES_BLOCKED_EXTENSIONS,
  extOf, isBlockedName, attachmentLimitFor, attachmentProblems, ownPath, loadAttachments,
};
