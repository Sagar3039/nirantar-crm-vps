/**
 * Media storage usage from MediaFile docs ({ sub_account_id, size | size_bytes, content_type }).
 */
const KINDS = ["image", "video", "audio", "document"];

function kindOf(contentType = "") {
  const ct = String(contentType || "");
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  return "document";
}

const sizeOf = (f) => Number(f.size ?? f.size_bytes) || 0;

function summarizeMediaFiles(files) {
  const byType = Object.fromEntries(KINDS.map((k) => [k, { bytes: 0, files: 0 }]));
  let totalBytes = 0;
  for (const f of files) {
    const b = sizeOf(f);
    const k = kindOf(f.content_type || f.contentType);
    byType[k].bytes += b;
    byType[k].files += 1;
    totalBytes += b;
  }
  return { totalBytes, fileCount: files.length, byType };
}

const MAX_FILES_PER_ACCOUNT = 20000;
const MAX_SUBACCOUNTS = 300;

function createStorageService({ db }) {
  async function filesOf(accountId) {
    let q = db.collection("MediaFile").where("sub_account_id", "==", accountId);
    if (typeof q.select === "function") q = q.select("size", "size_bytes", "content_type");
    const snap = await q.limit(MAX_FILES_PER_ACCOUNT).get();
    return snap.docs.map((d) => d.data());
  }

  async function forSubAccount(accountId) {
    return summarizeMediaFiles(await filesOf(accountId));
  }

  async function forAgency(agencyId) {
    const subs = await db.collection("SubAccount").where("agency_id", "==", agencyId).limit(MAX_SUBACCOUNTS).get();
    const all = [];
    const subAccounts = [];
    for (const s of subs.docs) {
      const files = await filesOf(s.id);
      const sum = summarizeMediaFiles(files);
      all.push(...files);
      subAccounts.push({ id: s.id, name: s.data().name || s.data().business_name || s.id, bytes: sum.totalBytes, files: sum.fileCount });
    }
    subAccounts.sort((a, b) => b.bytes - a.bytes);
    return { ...summarizeMediaFiles(all), subAccounts };
  }

  return { forSubAccount, forAgency };
}

module.exports = { createStorageService, summarizeMediaFiles, kindOf };
