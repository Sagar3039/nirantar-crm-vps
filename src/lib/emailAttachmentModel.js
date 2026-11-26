/**
 * Files and pictures in a bulk email: what the email services accept. Pure logic (no Firebase): unit tested in
 * tests/bulk-messaging.test.js. functions/src/lib/emailAttachments.js holds the same rules and checks them again when the
 * job is created; keep both in step.
 *
 *   Attached files   at most 5, 10 MB in total (3 MB through a connected Outlook mailbox); AWS SES refuses programs,
 *                    scripts and shortcuts by their extension (.exe, .js, .bat ...), so those cannot be attached.
 *   Pictures         go in the email as a link to the Media Storage file (<img src="...">): every recipient's email app
 *                    loads it, so only JPG, PNG and GIF (WebP, SVG, HEIC... are not shown by Outlook and others).
 */

const MB = 1024 * 1024;
export const MAX_EMAIL_ATTACHMENTS = 5;
export const MAX_EMAIL_ATTACHMENT_BYTES = 10 * MB;
export const OUTLOOK_ATTACHMENT_BYTES = 3 * MB;
/** A picture this big still works, but makes the email slow to open on a phone. */
export const LARGE_EMAIL_IMAGE_BYTES = 1 * MB;
export const EMAIL_IMAGE_TYPES = Object.freeze(["image/jpeg", "image/png", "image/gif"]);

/** docs.aws.amazon.com/ses/latest/dg/attachments.html "SES unsupported attachment types" (checked 2026-11-26). */
export const SES_BLOCKED_EXTENSIONS = Object.freeze(new Set([
  "ade", "adp", "app", "asp", "bas", "bat", "cer", "chm", "cmd", "com", "cpl", "crt", "csh", "der", "exe", "fxp", "gadget", "hlp",
  "hta", "inf", "ins", "isp", "its", "js", "jse", "ksh", "lib", "lnk", "mad", "maf", "mag", "mam", "maq", "mar", "mas", "mat",
  "mau", "mav", "maw", "mda", "mdb", "mde", "mdt", "mdw", "mdz", "msc", "msh", "msh1", "msh2", "mshxml", "msh1xml", "msh2xml",
  "msi", "msp", "mst", "ops", "pcd", "pif", "plg", "prf", "prg", "reg", "scf", "scr", "sct", "shb", "shs", "sys", "ps1",
  "ps1xml", "ps2", "ps2xml", "psc1", "psc2", "tmp", "url", "vb", "vbe", "vbs", "vps", "vsmacros", "vss", "vst", "vsw", "vxd",
  "ws", "wsc", "wsf", "wsh", "xnk",
]));

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name || "").trim());
  return m ? m[1].toLowerCase() : "";
}

export const isBlockedName = (name) => SES_BLOCKED_EXTENSIONS.has(extOf(name));
export const attachmentLimitFor = (mailboxProvider) => (mailboxProvider === "microsoft" ? OUTLOOK_ATTACHMENT_BYTES : MAX_EMAIL_ATTACHMENT_BYTES);
const sizeOf = (f) => Number(f?.size ?? f?.size_bytes) || 0;
const mb = (n) => `${Math.round((n / MB) * 10) / 10} MB`;

/** "Up to 5 files, 10 MB in total" (+ the Outlook note when it applies). */
export function attachmentLimitText(mailboxProvider) {
  return mailboxProvider === "microsoft"
    ? `Up to ${MAX_EMAIL_ATTACHMENTS} files, 3 MB in total (Outlook's limit). Programs and scripts (.exe, .js, .bat…) can't be attached.`
    : `Up to ${MAX_EMAIL_ATTACHMENTS} files, 10 MB in total. Programs and scripts (.exe, .js, .bat…) can't be attached.`;
}

/** Every reason the attached files cannot go ([] = fine). files: [{ name, size }]. */
export function attachmentProblems(files, mailboxProvider = null) {
  const list = Array.isArray(files) ? files : [];
  const out = [];
  if (list.length > MAX_EMAIL_ATTACHMENTS) out.push(`Attach at most ${MAX_EMAIL_ATTACHMENTS} files.`);
  for (const f of list) if (isBlockedName(f.name)) out.push(`Email services refuse .${extOf(f.name)} files ("${f.name}"). Zip it or share it as a link.`);
  const total = list.reduce((n, f) => n + sizeOf(f), 0);
  if (total > attachmentLimitFor(mailboxProvider)) {
    out.push(mailboxProvider === "microsoft"
      ? `Outlook mailboxes take up to 3 MB of attachments per email; these add up to ${mb(total)}. Remove a file or send from your workspace's email.`
      : `Attachments are limited to 10 MB in total; these add up to ${mb(total)}. Remove a file or share it as a link.`);
  }
  return out;
}

/**
 * Can this file be added to what is attached already? "" = yes, else why not (said before anything is added).
 * file: a Media Storage file { id, name, size } or a File.
 */
export function canAttach(file, attached = [], mailboxProvider = null) {
  const list = Array.isArray(attached) ? attached : [];
  if (file?.id && list.some((a) => a.media_id === file.id)) return `"${file.name}" is attached already.`;
  if (list.length >= MAX_EMAIL_ATTACHMENTS) return `Attach at most ${MAX_EMAIL_ATTACHMENTS} files.`;
  return attachmentProblems([...list, { name: file?.name, size: sizeOf(file) }], mailboxProvider)[0] || "";
}

/** A Media Storage file as an attachment of the dialog (and of the startBulkMessage payload, by media_id). */
export const toAttachment = (f) => ({ media_id: f.id, url: f.url, name: f.name, content_type: f.content_type || "", size: sizeOf(f) });

/** Can this picture go in the email body? "" = yes, else why not. */
export function emailImageProblem(file) {
  const type = String(file?.content_type || file?.type || "").toLowerCase();
  if (!/^https?:\/\//i.test(String(file?.url || ""))) return "This picture has no web link to show in an email. Upload it to Media Storage again.";
  if (!EMAIL_IMAGE_TYPES.includes(type)) return `Email apps such as Outlook can't show ${type.replace(/^image\//, "").toUpperCase() || "this kind of"} pictures. Use a JPG, PNG or GIF.`;
  return "";
}

const escAttr = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The <img> put in the email for a Media Storage picture: never wider than the screen on phones, its own width (at most
 * 600 px, the usual email width; Outlook on Windows reads only the width attribute) elsewhere, with its name as the alt
 * text for email apps that block pictures.
 */
export function emailImageHtml(file) {
  const w = Number(file?.width) || 0;
  const width = w > 0 ? ` width="${Math.min(600, Math.round(w))}"` : "";
  const alt = String(file?.name || "").replace(/\.[A-Za-z0-9]{1,5}$/, "").trim() || "Image";
  return `<img src="${escAttr(file?.url)}" alt="${escAttr(alt)}"${width} style="display:block;max-width:100%;height:auto;border:0" />`;
}
