/**
 * Memberships staff-side helpers (src/components/marketing/memberships/membershipsModel.js).
 * Run: node --test tests/memberships-model.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  plural, clampPct, coursePct, memberProgressPct, reorderList, orderUpdates, nextLessonId, chunk,
  parseMemberCsv, toMembersCsv, safeCsvCell, isHttpsUrl, fileNameFromUrl, formatMoney,
  renderWelcomePreview, unsupportedTags, hasLink, validateLesson, dq, sq,
} from "../src/components/marketing/memberships/membershipsModel.js";
import { parseRFC4180Csv } from "../src/utils/csvHelper.js";

test("plural picks the singular only for exactly one", () => {
  assert.equal(plural(0, "lesson"), "0 lessons");
  assert.equal(plural(1, "lesson"), "1 lesson");
  assert.equal(plural(2, "lesson"), "2 lessons");
  assert.equal(plural(1, "person", "people"), "1 person");
  assert.equal(plural(3, "person", "people"), "3 people");
  assert.equal(plural(undefined, "course"), "0 courses");
});

test("curly quote helpers", () => {
  assert.equal(dq("Gold Plan"), "“Gold Plan”");
  assert.equal(sq("Intro"), "‘Intro’");
  assert.equal(sq(""), "‘Untitled’");
});

test("clampPct never leaves 0..100", () => {
  assert.equal(clampPct(140), 100);
  assert.equal(clampPct(-3), 0);
  assert.equal(clampPct(NaN), 0);
  assert.equal(clampPct("49.6"), 50);
});

test("coursePct uses done/total and caps over-completion", () => {
  assert.equal(coursePct({ done: 3, total: 4 }), 75);
  assert.equal(coursePct({ done: 9, total: 4 }), 100, "lessons deleted after completion never push past 100%");
  assert.equal(coursePct({ pct: 130 }), 100);
  assert.equal(coursePct(null), 0);
});

test("memberProgressPct weights by lessons, clamps, and is null without data", () => {
  assert.equal(memberProgressPct({}), null);
  assert.equal(memberProgressPct({ progress: {} }), null);
  assert.equal(memberProgressPct({ progress: { a: { done: 1, total: 4 }, b: { done: 3, total: 4 } } }), 50);
  assert.equal(memberProgressPct({ progress: { a: { done: 10, total: 4 } } }), 100);
  assert.equal(memberProgressPct({ progress: { a: { done: -2, total: 4 } } }), 0);
  assert.equal(memberProgressPct({ progress: { a: { done: 2, total: 2 }, b: { done: 0, total: 8 } } }, ["b"]), 0);
  assert.equal(memberProgressPct({ progress: { a: { pct: 250 } } }), 100);
  assert.equal(memberProgressPct({ progress: { a: { done: 0, total: 0 } } }), null);
});

test("reorderList moves one item and leaves bad indexes alone", () => {
  const list = ["a", "b", "c", "d"];
  assert.deepEqual(reorderList(list, 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(reorderList(list, 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(reorderList(list, 1, 1), list);
  assert.deepEqual(reorderList(list, -1, 2), list);
  assert.deepEqual(reorderList(list, 0, 9), list);
  assert.notEqual(reorderList(list, 0, 1), list, "returns a new array");
  assert.deepEqual(list, ["a", "b", "c", "d"], "input untouched");
});

test("orderUpdates writes only the docs whose order changes", () => {
  const items = [{ id: "x", order: 0 }, { id: "y", order: 5 }, { id: "z" }];
  assert.deepEqual(orderUpdates(items), [{ id: "y", order: 1 }, { id: "z", order: 2 }]);
  assert.deepEqual(orderUpdates(reorderList([{ id: "a", order: 0 }, { id: "b", order: 1 }], 1, 0)), [{ id: "b", order: 0 }, { id: "a", order: 1 }]);
});

test("nextLessonId follows module order, then lesson order", () => {
  const modules = [{ id: "m2", order: 1 }, { id: "m1", order: 0 }];
  const lessons = [
    { id: "l3", module_id: "m2", order: 0 },
    { id: "l2", module_id: "m1", order: 1 },
    { id: "l1", module_id: "m1", order: 0 },
    { id: "lx", module_id: "gone", order: 0 },
  ];
  assert.equal(nextLessonId(modules, lessons, new Set()), "l1");
  assert.equal(nextLessonId(modules, lessons, new Set(["l1", "l2"])), "l3");
  assert.equal(nextLessonId(modules, lessons, ["l1", "l2", "l3"]), "lx", "orphan lessons come last");
  assert.equal(nextLessonId(modules, lessons, ["l1", "l2", "l3", "lx"]), null);
  assert.equal(nextLessonId([], [], []), null);
});

test("chunk splits into fixed-size batches", () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 200), []);
  assert.equal(chunk(Array.from({ length: 450 }, (_, i) => i), 200).length, 3);
});

test("parseMemberCsv: header row, any column order, first/last name", () => {
  const r = parseMemberCsv("First Name,Last Name,Email\nJane,Doe,JANE@X.com\nBob,,bob@y.org\n");
  assert.deepEqual(r.rows, [{ email: "jane@x.com", name: "Jane Doe" }, { email: "bob@y.org", name: "Bob" }]);
  assert.equal(r.total, 2);
  const r2 = parseMemberCsv("email_address,name\n a@b.co , Ann ");
  assert.deepEqual(r2.rows, [{ email: "a@b.co", name: "Ann" }]);
});

test("parseMemberCsv: headerless, dedupes, reports invalid rows with line numbers", () => {
  const r = parseMemberCsv("Jane,jane@x.com\nJANE,Jane@X.com\nnobody,not-an-email\n,\nAl,al@z.io");
  assert.deepEqual(r.rows.map((x) => x.email), ["jane@x.com", "al@z.io"]);
  assert.equal(r.rows[0].name, "Jane");
  assert.equal(r.duplicates, 1);
  assert.deepEqual(r.invalid.map((x) => [x.line, x.reason]), [[3, "Not a valid email address"]]);
});

test("parseMemberCsv: quoted fields and max rows", () => {
  const csv = 'email,name\n"x1@a.com","Doe, Jane"\nx2@a.com,B\nx3@a.com,C';
  const r = parseMemberCsv(csv, { maxRows: 2 });
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].name, "Doe, Jane");
  assert.equal(r.truncated, true);
  assert.deepEqual(parseMemberCsv(parseRFC4180Csv("email\nq@w.ee")).rows, [{ email: "q@w.ee", name: "" }], "accepts pre-parsed rows");
  assert.deepEqual(parseMemberCsv("").rows, []);
});

test("toMembersCsv is RFC-4180 quoted and formula-injection safe", () => {
  const csv = toMembersCsv(
    [
      { id: "1", name: "=HYPERLINK(\"http://evil\")", email: "a@b.co", status: "active", created_at: "2026-01-02T03:04:05Z", progress: { c: { done: 1, total: 2 } } },
      { id: "2", name: "+cmd", email: "@x@b.co", status: "revoked" },
      { id: "3", name: "-1", email: "c@d.co", status: "active" },
    ],
    { grantsByMember: { 1: [{ offer_name: "Gold" }, { offer_name: "Old", revoked_at: "x" }] } },
  );
  const lines = csv.split("\r\n");
  assert.equal(lines[0], '"Name","Email","Status","Joined","Last Login","Progress %","Offers"');
  assert.equal(lines[1], '"\'=HYPERLINK(""http://evil"")","a@b.co","Active","2026-01-02","","50","Gold"');
  assert.ok(lines[2].startsWith('"\'+cmd","\'@x@b.co","Revoked"'));
  assert.ok(lines[3].startsWith('"\'-1"'));
  assert.equal(safeCsvCell("hello"), "hello");
  assert.equal(safeCsvCell(null), "");
});

test("isHttpsUrl rejects http, javascript and junk", () => {
  assert.equal(isHttpsUrl("https://cdn.example.com/a.pdf"), true);
  assert.equal(isHttpsUrl("http://example.com/a.pdf"), false);
  assert.equal(isHttpsUrl("javascript:alert(1)"), false);
  assert.equal(isHttpsUrl("example.com"), false);
  assert.equal(isHttpsUrl(""), false);
});

test("fileNameFromUrl survives bad escapes", () => {
  assert.equal(fileNameFromUrl("https://x.com/files/My%20Guide.pdf?alt=media"), "My Guide.pdf");
  assert.equal(fileNameFromUrl("https://x.com/a/%E0%A4%A.pdf"), "%E0%A4%A.pdf");
  assert.equal(fileNameFromUrl(""), "File");
});

test("formatMoney uses the currency and falls back on bad codes", () => {
  assert.match(formatMoney(4900, "usd"), /49\.00/);
  assert.match(formatMoney(1250, "eur"), /12[.,]50/);
  assert.match(formatMoney(100, "not-a-currency"), /^NOT-A-CURRENCY 1\.00$/);
});

test("welcome preview fills only the supported tags and flags the rest", () => {
  assert.equal(
    renderWelcomePreview("{{membership.greeting}} {{ membership.offer_name }} from {{location.name}}", { offerName: "Gold", accountName: "Acme" }),
    "Hi Jane, Gold from Acme",
  );
  assert.equal(renderWelcomePreview("{{membership.login_link}}"), "{{membership.login_link}}", "unknown tags stay visible");
  assert.deepEqual(unsupportedTags("{{membership.offer_name}} {{contact.first_name}} {{membership.login_link}} {{ custom_values.x }}"), ["{{membership.login_link}}", "{{custom_values.x}}"]);
  assert.deepEqual(unsupportedTags("{{ location.name }} {{CONTACT.FIRST_NAME}}"), []);
  assert.equal(hasLink("See https://evil.example"), true);
  assert.equal(hasLink("visit www.x.com"), true);
  assert.equal(hasLink("evil.com/login"), true);
  assert.equal(hasLink("Write to jane@example.com"), false);
  assert.equal(hasLink("No links here."), false);
});

test("welcomeEmailProblem mirrors the server's saveOffer checks", async () => {
  const { welcomeEmailProblem, DEFAULT_WELCOME_SUBJECT, DEFAULT_WELCOME_BODY } = await import("../src/components/marketing/memberships/membershipsModel.js");
  assert.equal(welcomeEmailProblem({ subject: DEFAULT_WELCOME_SUBJECT, body: DEFAULT_WELCOME_BODY }), "");
  assert.equal(welcomeEmailProblem({ body: "Join our group: https://community.example.com/join" }), "", "one https link is allowed");
  assert.match(welcomeEmailProblem({ body: "a https://a.example/x and https://b.example/y" }), /at most one link/);
  assert.match(welcomeEmailProblem({ body: "http://plain.example/x" }), /https/);
  assert.match(welcomeEmailProblem({ body: "javascript:alert(1)" }), /https/);
  assert.match(welcomeEmailProblem({ subject: "Go to www.x.com" }), /subject can’t contain links/);
  assert.match(welcomeEmailProblem({ subject: "a\nb" }), /one line/);
  assert.match(welcomeEmailProblem({ subject: "x".repeat(151) }), /150/);
  assert.match(welcomeEmailProblem({ body: "Click {{membership.login_link}}" }), /\{\{membership\.login_link\}\} can’t be used/);
});

test("skipReasonLabel turns importMembers codes into words", async () => {
  const { skipReasonLabel } = await import("../src/components/marketing/memberships/membershipsModel.js");
  assert.equal(skipReasonLabel("already_has_access"), "Already has this offer");
  assert.equal(skipReasonLabel("invalid_email"), "Not a valid email address");
  assert.equal(skipReasonLabel("some_new_code"), "Some new code");
  assert.equal(skipReasonLabel("This email is already registered; contact support."), "This email is already registered; contact support.");
  assert.equal(skipReasonLabel(""), "Skipped");
});

test("validateLesson requires https for videos and files", () => {
  assert.equal(validateLesson({ title: "", type: "text" }), "Give the lesson a title.");
  assert.match(validateLesson({ title: "A", type: "video", video_url: "http://x.com/v.mp4" }), /https/);
  assert.equal(validateLesson({ title: "A", type: "video", video_url: "https://youtu.be/abcdefgh" }), "");
  assert.match(validateLesson({ title: "A", type: "file", files: [] }), /Attach/);
  assert.match(validateLesson({ title: "A", type: "text", files: [{ name: "x", url: "http://a.com/x" }] }), /‘x’ must start with https/);
});

test("membershipRights mirrors the server's general permission rules", async () => {
  const { membershipRights } = await import("../src/components/marketing/memberships/membershipsModel.js");
  assert.deepEqual(membershipRights(null), { canEdit: false, canDelete: false });
  assert.deepEqual(membershipRights({ isViewer: true, isSubAccountAdmin: false }), { canEdit: false, canDelete: false });
  assert.deepEqual(membershipRights({ isSubAccountAdmin: true }), { canEdit: true, canDelete: true });
  assert.deepEqual(membershipRights({ isStaff: true }), { canEdit: true, canDelete: false });
  assert.deepEqual(membershipRights({ isStaff: true, permissions: { general: { edit: false, delete: true } } }), { canEdit: false, canDelete: true });
  assert.deepEqual(membershipRights({ isStaff: true, permissions: { general: { delete: true } } }), { canEdit: true, canDelete: true });
});

test("welcome email checks agree with the server's validateOfferInput", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const server = require("../functions/src/growth/memberships.js");
  const { welcomeEmailProblem, WELCOME_TAGS } = await import("../src/components/marketing/memberships/membershipsModel.js");
  const base = { name: "Gold", course_ids: ["c1"], price_type: "free", status: "active" };
  const cases = [
    { subject: "", body: "" },
    { subject: "Welcome to {{membership.offer_name}}", body: "{{membership.greeting}}\n\nThanks, {{contact.first_name}}." },
    { subject: "", body: "Join us: https://community.example.com/join" },
    { subject: "", body: "https://a.example/x https://b.example/y" },
    { subject: "", body: "http://plain.example/x" },
    { subject: "www.example.com", body: "" },
    { subject: "", body: "{{membership.login_link}}" },
    { subject: "", body: "{{custom_values.promo}}" },
    { subject: "", body: "Visit example.com/path" },
    { subject: "x".repeat(151), body: "" },
    { subject: "", body: WELCOME_TAGS.map((t) => t.tag).join(" ") },
  ];
  for (const c of cases) {
    let serverOk = true;
    try { server.validateOfferInput({ ...base, welcome_subject: c.subject, welcome_body: c.body }); } catch { serverOk = false; }
    assert.equal(welcomeEmailProblem(c) === "", serverOk, `client and server disagree on ${JSON.stringify(c).slice(0, 80)}`);
  }
});
