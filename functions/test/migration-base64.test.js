const test = require("node:test");
const assert = require("node:assert/strict");
const { runMigration, parseDataUrl } = require("../src/migrations/2026-11-base64-to-storage");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function fakeDb(seed) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  return {
    store,
    collection: (c) => ({
      get: async () => ({
        docs: [...store.keys()].filter((k) => k.startsWith(`${c}/`)).map((k) => ({
          id: k.slice(c.length + 1),
          data: () => JSON.parse(JSON.stringify(store.get(k))),
          ref: { update: async (p) => store.set(k, { ...store.get(k), ...p }) },
        })),
      }),
    }),
  };
}

function fakeBucket() {
  const files = new Map();
  return { name: "test-bucket", files, file: (path) => ({ save: async (data, opts) => files.set(path, { data, opts }) }) };
}

test("parseDataUrl reads base64 and plain data URLs", () => {
  const png = parseDataUrl(PNG);
  assert.equal(png.contentType, "image/png");
  assert.ok(png.data.length > 20);
  const txt = parseDataUrl("data:text/plain,hello%20there");
  assert.equal(txt.data.toString(), "hello there");
  assert.equal(parseDataUrl("https://example.com/x.png"), null);
  assert.equal(parseDataUrl(""), null);
});

test("dry run reports without writing", async () => {
  const db = fakeDb({ "SubAccount/S1": { logo_url: PNG }, "Users/u1": { avatar_url: PNG } });
  const bucket = fakeBucket();
  const r = await runMigration({ db, bucket, dryRun: true });
  assert.equal(r.sub_account_logos, 1);
  assert.equal(r.user_photos, 1);
  assert.equal(bucket.files.size, 0);
  assert.equal(db.store.get("SubAccount/S1").logo_url, PNG);
});

test("apply moves logos, photos and snippet files to Storage and is safe to re-run", async () => {
  const db = fakeDb({
    "SubAccount/S1": { logo_url: PNG, name: "Riverside" },
    "SubAccount/S2": { logo_url: "https://firebasestorage.googleapis.com/v0/b/x/o/y" },
    "Users/u1": { avatar_url: PNG, photo_url: PNG, first_name: "Asha" },
    "Snippet/n1": { sub_account_id: "S1", attachments: [{ name: "price list.pdf", url: "data:application/pdf;base64,JVBERi0xLjQK", type: "application/pdf" }, { name: "site", url: "https://example.com" }] },
    "Snippet/n2": { attachments: [{ name: "x.png", url: PNG }] },
    "Agency/A1": { favicon: PNG + "A".repeat(300) },
  });
  const bucket = fakeBucket();
  const authCalls = [];
  const auth = { getUser: async () => ({ photoURL: PNG }), updateUser: async (uid, p) => authCalls.push([uid, p]) };
  const r = await runMigration({ db, bucket, auth, dryRun: false, now: 1000 });

  assert.equal(r.sub_account_logos, 1);
  assert.equal(r.user_photos, 1);
  assert.equal(r.snippet_files, 1);
  assert.deepEqual(r.skipped, ["Snippet/n2: no sub_account_id"]);
  assert.equal(r.other_base64_fields.length, 1);

  const logo = db.store.get("SubAccount/S1").logo_url;
  assert.match(logo, /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/accounts%2FS1%2Fbranding%2Flogo_1000\.png\?alt=media&token=/);
  assert.equal(db.store.get("SubAccount/S1").name, "Riverside");

  const user = db.store.get("Users/u1");
  assert.equal(user.avatar_url, user.photo_url, "the same picture is uploaded once");
  assert.equal([...bucket.files.keys()].filter((k) => k.startsWith("users/u1/")).length, 1);
  assert.equal(authCalls.length, 1);

  const att = db.store.get("Snippet/n1").attachments;
  assert.equal(att[0].path, "accounts/S1/conversations/snippets/1000_0_price_list.pdf");
  assert.equal(att[0].content_type, "application/pdf");
  assert.ok(att[0].url.startsWith("https://"));
  assert.equal(att[1].url, "https://example.com");

  const saved = bucket.files.get("accounts/S1/branding/logo_1000.png");
  assert.equal(saved.opts.metadata.contentType, "image/png");
  assert.ok(saved.opts.metadata.metadata.firebaseStorageDownloadTokens);

  const again = await runMigration({ db, bucket, auth, dryRun: false, now: 2000 });
  assert.equal(again.sub_account_logos + again.user_photos + again.snippet_files, 0);
});
