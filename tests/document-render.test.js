/**
 * Documents renderer + public signing page: pure helpers (sanitizer, field progress / validation, sign payload,
 * PDF page planning, certificate, endpoint + state mapping).
 * Run: node --test tests/document-render.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeHtml, safeUrl, decodeEntities, readValue, normalizeSignature, isFieldFilled, requiredProgress, nextFieldAfter,
  validateFieldValue, validateValues, buildSignPayload, dataUrlBytes, MAX_SIGNATURE_BYTES, pricingKey, effectivePricing,
  planPdfPages, chunkPages, pdfGeometry, pdfFileName, maskEmail, certificateModel, certificateHtml, documentsApiBase,
  signingState, errorState, pendingSigners, todayIso, isIsoDate, strokeBounds, fitScale, initialsOf, toDate,
} from "../src/components/documents/render/renderModel.js";

const field = (id, kind, role_id = "client", required = true, extra = {}) => ({ id: `b_${id}`, type: "field", field: { id, kind, label: kind, required, role_id, ...extra } });
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/* ------------------------------------------------------------------------------------------- sanitizer */

test("sanitizer removes scripts, styles and frames together with their content", () => {
  const out = sanitizeHtml('<p>Hi</p><script>alert(1)</script><style>p{color:red}</style><iframe src="https://x"></iframe><p>after</p>');
  assert.equal(out, "<p>Hi</p><p>after</p>");
  assert.equal(sanitizeHtml("<SCRIPT>alert(1)</SCRIPT >ok"), "ok");
  assert.equal(sanitizeHtml("<script/>alert(1)</script>x"), "x");
  assert.equal(sanitizeHtml("<p>a<script>never closed"), "<p>a</p>");
});

test("sanitizer strips event handlers and unknown attributes", () => {
  const out = sanitizeHtml('<p onclick="steal()" data-x="1" class="ql-align-center fixed inset-0" style="color: red; position: fixed">x</p>');
  assert.equal(out, '<p class="ql-align-center" style="color: red">x</p>');
  assert.ok(!/onerror|onload/i.test(sanitizeHtml('<img src="https://a.test/x.png" onerror="alert(1)" onload=alert(2)>')));
});

test("sanitizer blocks javascript: and other unsafe URLs, including encoded ones", () => {
  for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " java\tscript:alert(1)", "&#106;avascript:alert(1)", "&#x6A;avascript&colon;alert(1)", "vbscript:x", "data:text/html,<script>alert(1)</script>"]) {
    const out = sanitizeHtml(`<a href="${href}">x</a>`);
    assert.ok(!/href/.test(out), `${href} -> ${out}`);
  }
  assert.equal(sanitizeHtml('<a href="https://example.com/a?b=1&amp;c=2" target="_blank">x</a>'), '<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">x</a>');
  assert.equal(sanitizeHtml('<a href="mailto:a@b.co">m</a>'), '<a href="mailto:a@b.co">m</a>');
  assert.equal(sanitizeHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=">'), "<img>");
  assert.equal(sanitizeHtml(`<img src="${PNG}" alt="dot">`), `<img src="${PNG}" alt="dot">`);
  assert.ok(!/style/.test(sanitizeHtml('<p style="background-color: url(javascript:alert(1))">x</p>')));
});

test("sanitizer escapes anything that is not a well-formed allowed tag and balances output", () => {
  assert.equal(sanitizeHtml("<img/src=x onerror=alert(1)>"), "&lt;img/src=x onerror=alert(1)&gt;");
  assert.equal(sanitizeHtml('<a href="x"onclick="y">z</a>'), '&lt;a href="x"onclick="y"&gt;z');
  assert.equal(sanitizeHtml("1 < 2 and 3 > 2"), "1 &lt; 2 and 3 &gt; 2");
  assert.equal(sanitizeHtml("<p><strong>bold <em>both</p>tail"), "<p><strong>bold <em>both</em></strong></p>tail");
  assert.equal(sanitizeHtml("</div>stray<br/><!-- c --><hr>"), "stray<br><hr>");
  assert.equal(sanitizeHtml('<p title="a &quot;q&quot; <b>">t</p>'), '<p title="a &quot;q&quot; &lt;b&gt;">t</p>');
  assert.equal(sanitizeHtml('<ul><li data-list="bullet" class="ql-indent-1 bad" onclick="x">one</li></ul>'), '<ul><li data-list="bullet" class="ql-indent-1">one</li></ul>');
  assert.equal(sanitizeHtml(null), "");
});

test("safeUrl / decodeEntities", () => {
  assert.equal(safeUrl("/pay/invoice/abc"), "/pay/invoice/abc");
  assert.equal(safeUrl("https://x.test/a.png", { image: true }), "https://x.test/a.png");
  assert.equal(safeUrl("tel:+15551234"), "tel:+15551234");
  assert.equal(safeUrl("tel:+15551234", { image: true }), "");
  assert.equal(safeUrl("javascript:alert(1)"), "");
  assert.equal(decodeEntities("&#60;&#x3e;&amp;&unknown;"), "<>&&unknown;");
});

/* ------------------------------------------------------------------------------------------- values + progress */

const blocks = [
  { id: "h", type: "heading", text: "Agreement", level: 1 },
  field("sig", "signature"),
  field("ini", "initials"),
  field("name", "text"),
  field("start", "date", "client", false),
  field("agree", "checkbox"),
  field("ds", "date_signed"),
  field("csig", "signature", "company"),
];

test("requiredProgress counts the signer's required fields (not auto-filled ones, not other roles)", () => {
  const p0 = requiredProgress(blocks, "client", {});
  assert.deepEqual([p0.done, p0.total, p0.nextFieldId], [0, 4, "sig"]);
  const p1 = requiredProgress(blocks, "client", { sig: { type: "draw", data: PNG }, name: "  ", agree: false });
  assert.deepEqual([p1.done, p1.total, p1.remaining], [1, 4, ["ini", "name", "agree"]]);
  const p2 = requiredProgress(blocks, "client", { sig: { type: "type", text: "Jane" }, ini: PNG, name: "Jane", agree: true });
  assert.deepEqual([p2.done, p2.total, p2.nextFieldId], [4, 4, null]);
  assert.equal(requiredProgress(blocks, null, {}).total, 0);
  assert.equal(requiredProgress(blocks, "company", {}).total, 1);
});

test("nextFieldAfter moves forward through unfinished fields and wraps around", () => {
  const values = { ini: { type: "type", text: "JD" } };
  assert.equal(nextFieldAfter(blocks, "client", values, null), "sig");
  assert.equal(nextFieldAfter(blocks, "client", values, "sig"), "name");
  assert.equal(nextFieldAfter(blocks, "client", values, "agree"), "sig");
  assert.equal(nextFieldAfter(blocks, "client", { sig: PNG, ini: PNG, name: "x", agree: true }, null), null);
});

test("readValue / normalizeSignature accept every shape a value arrives in", () => {
  assert.deepEqual(readValue({ value: "x", recipient_id: "r1", at: 5 }), { value: "x", recipientId: "r1", at: 5 });
  assert.deepEqual(readValue({ type: "type", text: "J" }).value, { type: "type", text: "J" });
  assert.deepEqual(normalizeSignature("https://cdn.test/s.png"), { kind: "image", src: "https://cdn.test/s.png" });
  assert.equal(normalizeSignature({ value: { type: "draw", data: PNG }, recipient_id: "r" }).kind, "image");
  assert.deepEqual(normalizeSignature({ type: "type", text: " Jane Doe ", font: "brush" }), { kind: "text", text: "Jane Doe", font: "brush" });
  assert.equal(normalizeSignature("javascript:alert(1)"), null);
  assert.equal(normalizeSignature({ type: "draw" }), null);
  assert.equal(isFieldFilled({ kind: "checkbox" }, "true"), true);
  assert.equal(isFieldFilled({ kind: "checkbox" }, false), false);
});

test("validateFieldValue gives one plain message per problem", () => {
  assert.equal(validateFieldValue({ kind: "text", required: true }, ""), "This field is required.");
  assert.equal(validateFieldValue({ kind: "text", required: false }, ""), "");
  assert.match(validateFieldValue({ kind: "text", required: true }, "x".repeat(501)), /under 500/);
  assert.equal(validateFieldValue({ kind: "date", required: true }, "2026-02-30"), "Enter a valid date.");
  assert.equal(validateFieldValue({ kind: "date", required: true }, "2026-02-28"), "");
  assert.equal(validateFieldValue({ kind: "checkbox", required: true }, false), "Tick this box to continue.");
  assert.equal(validateFieldValue({ kind: "signature", required: true }, null), "Add your signature.");
  assert.equal(validateFieldValue({ kind: "initials", required: true }, null), "Add your initials.");
  assert.equal(validateFieldValue({ kind: "signature", required: true }, { type: "draw", data: PNG }), "");
  const huge = `data:image/png;base64,${"A".repeat(Math.ceil((MAX_SIGNATURE_BYTES + 10) * 4 / 3))}`;
  assert.match(validateFieldValue({ kind: "signature", required: true }, { type: "draw", data: huge }), /too large/);
  const errs = validateValues(blocks.filter((b) => b.type === "field").map((b) => b.field).filter((f) => f.role_id === "client"), { name: "Jane", ds: todayIso() });
  assert.deepEqual(Object.keys(errs).sort(), ["agree", "ini", "sig"]);
});

test("buildSignPayload sends one signature / initials and the signer's other values only", () => {
  const sig = { type: "draw", data: PNG };
  const values = {
    sig, ini: { type: "type", text: " JD ", font: "casual", data: PNG, extra: "dropped" }, name: "Jane", start: "", agree: true,
    ds: "2026-11-17", csig: { type: "draw", data: PNG }, [pricingKey("p1", "i1")]: false, "pricing:bad": "yes",
  };
  const out = buildSignPayload(blocks, "client", values);
  assert.deepEqual(out.signature, { type: "draw", data: PNG });
  assert.deepEqual(out.initials, { type: "type", data: PNG, text: "JD", font: "casual" });
  assert.deepEqual(out.values, { name: "Jane", agree: true, ds: "2026-11-17", "pricing:p1:i1": false });
});

test("effectivePricing applies the signer's optional-item choices to the totals", () => {
  const block = { id: "p1", type: "pricing", tax_percent: 10, items: [
    { id: "a", name: "Setup", quantity: 1, unit_price: 100 },
    { id: "b", name: "Extra", quantity: 2, unit_price: 50, optional: true, selected: false },
  ] };
  assert.equal(effectivePricing(block, {}).totals.total, 110);
  assert.equal(effectivePricing(block, { [pricingKey("p1", "b")]: true }).totals.total, 220);
  assert.equal(effectivePricing({ ...block, items: [block.items[0], { ...block.items[1], selected: true }] }, { "pricing:p1:b": false }).totals.subtotal, 100);
});

test("signature helpers", () => {
  assert.equal(dataUrlBytes("data:image/png;base64,QUJD"), 3);
  assert.equal(dataUrlBytes("data:image/png;base64,QUI="), 2);
  assert.deepEqual(strokeBounds([{ points: [{ x: 10, y: 20 }, { x: 30, y: 25 }] }], 2), { x: 8, y: 18, width: 24, height: 9 });
  assert.equal(strokeBounds([], 2), null);
  assert.equal(fitScale(1800, 100, 900, 300, 2), 0.5);
  assert.equal(fitScale(100, 50, 900, 300, 2), 2);
  assert.equal(initialsOf(" jane  van doe smith "), "JVD");
  assert.equal(isIsoDate(todayIso(new Date(2026, 0, 5))), true);
  assert.equal(todayIso(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(toDate({ _seconds: 10 }).getTime(), 10000);
  assert.equal(toDate("2026-03-04").getDate(), 4);
  assert.equal(toDate("nope"), null);
});

/* ------------------------------------------------------------------------------------------- pdf */

test("planPdfPages: no breaks -> full pages, last page shorter", () => {
  assert.deepEqual(planPdfPages({ totalHeight: 2500, pageHeight: 1000 }), [{ start: 0, end: 1000 }, { start: 1000, end: 2000 }, { start: 2000, end: 2500 }]);
  assert.deepEqual(planPdfPages({ totalHeight: 0, pageHeight: 1000 }), []);
});

test("planPdfPages ends pages at the lowest safe break that keeps the page reasonably full", () => {
  const pages = planPdfPages({ totalHeight: 2200, pageHeight: 1000, breaks: [300, 950, 980, 1010, 1500, 1990] });
  assert.deepEqual(pages, [{ start: 0, end: 980 }, { start: 980, end: 1500 }, { start: 1500, end: 2200 }]);
  // A break too close to the top is ignored (would leave a nearly empty page): cut at the page height instead.
  assert.deepEqual(planPdfPages({ totalHeight: 1500, pageHeight: 1000, breaks: [100] }), [{ start: 0, end: 1000 }, { start: 1000, end: 1500 }]);
});

test("planPdfPages honours page breaks and never makes empty pages", () => {
  const pages = planPdfPages({ totalHeight: 1800, pageHeight: 1000, hardBreaks: [0, 400, 400, 1800], breaks: [900] });
  assert.deepEqual(pages, [{ start: 0, end: 400 }, { start: 400, end: 900 }, { start: 900, end: 1800 }]);
  for (const p of pages) assert.ok(p.end - p.start > 0 && p.end - p.start <= 1000);
  // a hard break wins over a later soft one
  assert.deepEqual(planPdfPages({ totalHeight: 1200, pageHeight: 1000, hardBreaks: [600], breaks: [990] }), [{ start: 0, end: 600 }, { start: 600, end: 1200 }]);
});

test("chunkPages keeps every capture under the canvas limits", () => {
  const pages = planPdfPages({ totalHeight: 10000, pageHeight: 1000 });
  const chunks = chunkPages(pages, { width: 794, scale: 2, maxArea: 16_000_000, maxSide: 16_000 });
  assert.deepEqual(chunks.flat(), pages.map((_, i) => i));
  for (const c of chunks) {
    const h = c.reduce((s, i) => s + (pages[i].end - pages[i].start), 0) * 2;
    assert.ok(h * 794 * 2 <= 16_000_000 && h <= 16_000, `chunk ${c} too big`);
  }
  assert.deepEqual(chunkPages([{ start: 0, end: 50000 }], { width: 794 }), [[0]]);
});

test("pdfGeometry / pdfFileName", () => {
  const a4 = pdfGeometry("a4");
  assert.equal(a4.sheetWidthPx, 794);
  assert.ok(a4.contentHeightPx > 900 && a4.contentHeightPx < 1123);
  assert.equal(pdfGeometry("nope").format, "a4");
  assert.equal(pdfGeometry("letter").pageWidthMm, 215.9);
  assert.equal(pdfFileName('Service: "Agreement" / 2026?'), "Service Agreement 2026.pdf");
  assert.equal(pdfFileName("  "), "Document.pdf");
  assert.equal(pdfFileName("..hidden"), "hidden.pdf");
});

test("certificateModel masks emails, takes IPs from signed events and sorts the history", () => {
  const doc = {
    id: "doc1", name: "MSA", final_hash: "abc123", status: "completed",
    roles: [{ id: "client", label: "Client" }],
    recipients: [{ id: "r1", role_id: "client", name: "Jane Doe", email: "jane.doe@example.com", status: "signed", signed_at: 2000 }],
  };
  const events = [
    { type: "signed", recipient_id: "r1", ip: "203.0.113.9", at: 2000 },
    { type: "sent", recipient_id: "r1", at: 1000 },
    { type: "completed", at: 3000 },
  ];
  const m = certificateModel(doc, { events });
  assert.equal(m.signers[0].email, "j***e@example.com");
  assert.equal(m.signers[0].ip, "203.0.113.9");
  assert.equal(m.signers[0].role, "Client");
  assert.deepEqual(m.events.map((e) => e.label), ["Sent (Jane Doe)", "Signed (Jane Doe)", "Completed by all parties"]);
  assert.equal(m.document.hash, "abc123");
  assert.ok(m.document.completedAt);
  const html = certificateHtml(certificateModel({ ...doc, name: '<img src=x onerror="alert(1)">' }, { events }));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"));
  assert.equal(maskEmail("ab@x.co"), "a***@x.co");
  assert.equal(maskEmail(""), "");
});

/* ------------------------------------------------------------------------------------------- endpoint + states */

test("documentsApiBase uses us-west1, and the emulator only on localhost with the flag", () => {
  assert.equal(documentsApiBase({}, "app.example.com"), "https://us-west1-nirantarcrm.cloudfunctions.net/documentsPublic");
  assert.equal(documentsApiBase({ VITE_USE_FIREBASE_EMULATOR: "true", VITE_FIREBASE_PROJECT_ID: "demo-x" }, "localhost"), "http://127.0.0.1:5001/demo-x/us-west1/documentsPublic");
  assert.equal(documentsApiBase({ VITE_USE_EMULATOR: "true" }, "127.0.0.1"), "http://127.0.0.1:5001/nirantarcrm/us-west1/documentsPublic");
  assert.equal(documentsApiBase({ VITE_USE_FIREBASE_EMULATOR: "true" }, "crm.example.com"), "https://us-west1-nirantarcrm.cloudfunctions.net/documentsPublic");
  assert.equal(documentsApiBase({ VITE_DOCUMENTS_API_BASE: "https://x.test/api/" }, "localhost"), "https://x.test/api");
});

test("signingState maps the GET /doc response to the screen to show", () => {
  const base = { document: { status: "sent" }, me: { status: "viewed" }, canSign: true };
  assert.equal(signingState(base), "sign");
  assert.equal(signingState({ ...base, canSign: false, reason: "waiting_for_others" }), "waiting");
  assert.equal(signingState({ ...base, canSign: false }), "waiting");
  assert.equal(signingState({ ...base, canSign: false, me: { status: "signed" } }), "signed");
  assert.equal(signingState({ ...base, document: { status: "completed" }, me: { status: "signed" } }), "completed");
  assert.equal(signingState({ ...base, document: { status: "voided" } }), "voided");
  assert.equal(signingState({ ...base, document: { status: "declined" } }), "declined");
  assert.equal(signingState({ ...base, document: { status: "declined" }, me: { status: "declined" } }), "declined_by_me");
  assert.equal(signingState({ ...base, document: { status: "sent", expires_at: "2020-01-01T00:00:00Z" } }), "expired");
  assert.equal(signingState({ ...base, canSign: false, reason: "something_else" }), "unavailable");
});

test("errorState / pendingSigners", () => {
  assert.equal(errorState({ status: 404 }), "invalid");
  assert.equal(errorState({ status: 410 }), "expired");
  assert.equal(errorState({ status: 410, code: "voided" }), "voided");
  assert.equal(errorState({ status: 500 }), "error");
  assert.equal(errorState(new TypeError("Failed to fetch")), "network");
  const res = { me: { recipient_id: "r1" }, recipients: [{ id: "r1", name: "Me" }, { id: "r2", name: "Ann", status: "viewed" }, { id: "r3", name: "Bo", status: "signed" }] };
  assert.deepEqual(pendingSigners(res), ["Ann"]);
});
