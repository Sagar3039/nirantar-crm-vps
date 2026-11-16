/**
 * One-time migration (safe to re-run): moves images and files that older builds saved as base64 "data:" text inside
 * Firestore documents into Cloud Storage, and replaces the text with the file's download URL.
 *
 *   SubAccount.logo_url                    -> accounts/{id}/branding/logo_{ts}.{ext}
 *   Users.avatar_url / photo_url / photoURL -> users/{uid}/avatar_{ts}.{ext}   (and the Auth profile photo, if it was base64)
 *   Snippet.attachments[].url              -> accounts/{sub_account_id}/conversations/snippets/{ts}_{name}
 *                                             (also gains `path`, so inserting the snippet attaches the file)
 *
 * It also reports any other top-level base64 fields it sees on those collections and on Agency, without changing them.
 * `dryRun` (default true) only reports what would change.
 */
const crypto = require("node:crypto");

const DATA_URL = /^data:([^;,]*)((?:;[^;,]*)*?),([\s\S]*)$/;

function parseDataUrl(value) {
  if (typeof value !== "string" || !value.startsWith("data:")) return null;
  const m = DATA_URL.exec(value);
  if (!m) return null;
  const contentType = (m[1] || "application/octet-stream").toLowerCase();
  const isBase64 = /;base64/i.test(m[2] || "");
  let data;
  try {
    data = isBase64 ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8");
  } catch {
    return null;
  }
  if (!data.length) return null;
  return { contentType, data };
}

const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "application/pdf": "pdf" };
const extFor = (contentType) => EXT[contentType] || (contentType.split("/")[1] || "bin").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "bin";
const safeName = (name) => String(name || "file").replace(/[^\w.-]+/g, "_").replace(/^_+/, "").slice(-120) || "file";

/** Saves bytes to Storage with a download token and returns { path, url } (same URL shape getDownloadURL returns). */
async function saveFile(bucket, path, { contentType, data }, cacheControl = "public, max-age=31536000") {
  const token = crypto.randomUUID();
  await bucket.file(path).save(data, {
    resumable: false,
    metadata: { contentType, cacheControl, metadata: { firebaseStorageDownloadTokens: token } },
  });
  return { path, url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}` };
}

function noteOtherFields(report, collection, id, data, handled) {
  for (const [k, v] of Object.entries(data || {})) {
    if (handled.includes(k)) continue;
    if (typeof v === "string" && v.startsWith("data:") && v.length > 200) {
      report.other_base64_fields.push(`${collection}/${id}.${k} (${Math.round(v.length / 1024)} KB)`);
    }
  }
}

async function migrateSubAccounts({ db, bucket, dryRun, now, report }) {
  const snap = await db.collection("SubAccount").get();
  for (const d of snap.docs) {
    const s = d.data() || {};
    noteOtherFields(report, "SubAccount", d.id, s, ["logo_url"]);
    const parsed = parseDataUrl(s.logo_url);
    if (!parsed) continue;
    report.sub_account_logos++;
    if (dryRun) continue;
    const { url } = await saveFile(bucket, `accounts/${d.id}/branding/logo_${now}.${extFor(parsed.contentType)}`, parsed);
    await d.ref.update({ logo_url: url });
  }
}

const USER_PHOTO_FIELDS = ["avatar_url", "photo_url", "photoURL"];

async function migrateUsers({ db, bucket, auth, dryRun, now, report }) {
  const snap = await db.collection("Users").get();
  for (const d of snap.docs) {
    const u = d.data() || {};
    noteOtherFields(report, "Users", d.id, u, USER_PHOTO_FIELDS);
    const fields = USER_PHOTO_FIELDS.filter((f) => parseDataUrl(u[f]));
    if (!fields.length) continue;
    report.user_photos++;
    if (dryRun) continue;
    const saved = new Map(); // the same picture is often in several fields: upload it once
    const patch = {};
    for (const f of fields) {
      if (!saved.has(u[f])) {
        const parsed = parseDataUrl(u[f]);
        const { url } = await saveFile(bucket, `users/${d.id}/avatar_${now}_${saved.size}.${extFor(parsed.contentType)}`, parsed);
        saved.set(u[f], url);
      }
      patch[f] = saved.get(u[f]);
    }
    await d.ref.update(patch);
    if (auth) {
      try {
        const authUser = await auth.getUser(d.id);
        if (authUser.photoURL && authUser.photoURL.startsWith("data:")) {
          await auth.updateUser(d.id, { photoURL: patch.photoURL || patch.avatar_url || patch.photo_url });
        }
      } catch { /* no Auth account for this profile: nothing to update */ }
    }
  }
}

async function migrateSnippets({ db, bucket, dryRun, now, report }) {
  const snap = await db.collection("Snippet").get();
  for (const d of snap.docs) {
    const s = d.data() || {};
    const list = Array.isArray(s.attachments) ? s.attachments : [];
    const idx = list.map((a, i) => (a && parseDataUrl(a.url) ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) continue;
    if (!s.sub_account_id) {
      report.skipped.push(`Snippet/${d.id}: no sub_account_id`);
      continue;
    }
    report.snippet_files += idx.length;
    if (dryRun) continue;
    const next = [...list];
    for (const i of idx) {
      const a = list[i];
      const parsed = parseDataUrl(a.url);
      const contentType = a.type || a.content_type || parsed.contentType;
      const path = `accounts/${s.sub_account_id}/conversations/snippets/${now}_${i}_${safeName(a.name || `file.${extFor(contentType)}`)}`;
      const { url } = await saveFile(bucket, path, { contentType, data: parsed.data }, "private, max-age=3600");
      next[i] = { ...a, url, path, content_type: contentType, type: contentType, size: parsed.data.length };
    }
    await d.ref.update({ attachments: next });
  }
}

async function scanAgencies({ db, report }) {
  const snap = await db.collection("Agency").get();
  for (const d of snap.docs) noteOtherFields(report, "Agency", d.id, d.data(), []);
}

async function runMigration({ db, bucket, auth = null, dryRun = true, now = Date.now() }) {
  const report = { dryRun, sub_account_logos: 0, user_photos: 0, snippet_files: 0, other_base64_fields: [], skipped: [] };
  await migrateSubAccounts({ db, bucket, dryRun, now, report });
  await migrateUsers({ db, bucket, auth, dryRun, now, report });
  await migrateSnippets({ db, bucket, dryRun, now, report });
  await scanAgencies({ db, report });
  return report;
}

module.exports = { runMigration, parseDataUrl };
