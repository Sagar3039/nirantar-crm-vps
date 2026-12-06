/** The sites / memberships backend flags and request mapping (src/lib/sitesApiModel.js), and that the screens route through them. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sitesBackendFor, membershipsBackendFor, membershipListRequest, applyRest, membershipCallRequest, portalCallRequest, vpsDnsRecords } from "../src/lib/sitesApiModel.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = (p) => readFileSync(path.join(root, p), "utf8");
const API = { VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default; each module has its own flag and account list", () => {
  assert.equal(sitesBackendFor("S1", {}), "firestore");
  assert.equal(sitesBackendFor("S1", { VITE_SITES_BACKEND: "postgres" }), "firestore", "no API URL -> no switch");
  assert.equal(sitesBackendFor("S1", { ...API, VITE_SITES_BACKEND: "postgres" }), "postgres");
  assert.equal(membershipsBackendFor("S1", { ...API, VITE_SITES_BACKEND: "postgres" }), "firestore");
  const only = { ...API, VITE_MEMBERSHIPS_BACKEND: "postgres", VITE_MEMBERSHIPS_PG_ACCOUNTS: "S1, S9" };
  assert.equal(membershipsBackendFor("S9", only), "postgres");
  assert.equal(membershipsBackendFor("S2", only), "firestore");
});

test("list / callable / portal requests map to the VPS routes", () => {
  const r = membershipListRequest("Lesson", { sub_account_id: "S1", course_id: "c1", module_id: "m1", type: "video" });
  assert.equal(r.path, "/v1/accounts/S1/memberships/content/Lesson");
  assert.deepEqual(r.query, { course_id: "c1", module_id: "m1" });
  assert.deepEqual(applyRest([{ type: "video" }, { type: "text" }], r.rest), [{ type: "video" }]);
  assert.equal(membershipListRequest("MemberAccess", { sub_account_id: "S1", offer_id: "o1" }).path, "/v1/accounts/S1/memberships/offers/o1/grants");
  assert.equal(membershipListRequest("Member", { sub_account_id: "S1" }), null);
  assert.equal(membershipListRequest("Offer", {}), null);
  assert.deepEqual(membershipCallRequest("membershipsStaff", { accountId: "S1", action: "deleteContent", kind: "module", id: "m1" }), { method: "DELETE", path: "/v1/accounts/S1/memberships/content/CourseModule/m1" });
  assert.equal(membershipCallRequest("memberGrantAccess", { accountId: "S1" }).path, "/v1/accounts/S1/memberships/grant");
  assert.equal(membershipCallRequest("membershipsStaff", { accountId: "S1", action: "importMembers" }), null);
  assert.deepEqual(portalCallRequest("memberMarkLessonComplete", { accountId: "S1", lessonId: "l1", completed: false }), { method: "POST", path: "/v1/portal/S1/lessons/l1/complete", body: { completed: false }, auth: true });
  assert.equal(portalCallRequest("memberPortalInfo", { accountId: "S1" }).auth, false);
  // the sign-in link is minted and emailed by our server (not Firebase Auth's own email)
  assert.deepEqual(portalCallRequest("authEmail", { action: "member_link", accountId: "S1", email: "a@b.co", url: "https://app/portal/S1" }), { method: "POST", path: "/membersPublic/S1/sign-in-link", body: { email: "a@b.co", url: "https://app/portal/S1" }, auth: false });
});

test("the sites, forms and memberships screens use the VPS API only (Firebase-zero)", () => {
  for (const f of ["src/pages/account/AccountSites.jsx", "src/components/sites/SiteEditor.jsx", "src/components/sites/FormBuilder.jsx", "src/components/sites/FormSubmissions.jsx"]) {
    assert.match(src(f), /sitesPg\.\w+\(accountId/, f);
    assert.doesNotMatch(src(f), /firebase\/firestore|usesPgSites/, f);
  }
  // Firebase-zero: memberships go to the VPS only (no backend switch, no Firestore)
  assert.match(src("src/components/marketing/memberships/membershipsApi.js"), /msRequest\("GET", r\.path/);
  assert.doesNotMatch(src("src/components/marketing/memberships/membershipsApi.js"), /firebase\/firestore|usesPgMemberships/);
  assert.match(src("src/lib/portalFirebase.js"), /const run = \(\) => vpsCall\(name, data\)/, "the portal calls the VPS only (Firebase-zero)");
  assert.match(src("src/lib/serverImport.js"), /membersImportTransport/);
});

test("custom domain DNS help on the VPS: A / AAAA records to this server, apex and subdomain", () => {
  assert.deepEqual(vpsDnsRecords("example.com", ["203.0.113.5", "2001:db8::5"]), [
    { type: "A", host: "@", value: "203.0.113.5" }, { type: "AAAA", host: "@", value: "2001:db8::5" },
  ]);
  assert.deepEqual(vpsDnsRecords("www.shop.example.com", ["203.0.113.5"]), [{ type: "A", host: "www.shop", value: "203.0.113.5" }]);
  assert.deepEqual(vpsDnsRecords("example.com", []), []);
  assert.deepEqual(vpsDnsRecords("", ["203.0.113.5"]), []);
});
