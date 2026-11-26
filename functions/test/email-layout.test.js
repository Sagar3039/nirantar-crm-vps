// Run with: cd functions && node --test test/email-layout.test.js
// lib/emailLayout.js: the shared layout of every notification and transactional email.
const test = require("node:test");
const assert = require("node:assert");
const { renderEmail, brandOf, agencyBrand, subjectLine, plainName, safeUrl, buttonColor, DEFAULT_COLOR } = require("../src/lib/emailLayout");

test("html and plain text carry the same content", () => {
  const { html, text } = renderEmail({
    title: "New booking", intro: ["Jane booked a call.", "See the details below."],
    blocks: [
      "A plain paragraph.",
      { type: "rows", rows: [["When", "1 Dec 2026, 3:30 PM"], ["Join link", "https://meet.test/abc"], ["Empty", ""], ["Missing", undefined]] },
      { type: "amounts", rows: [{ label: "Website", amount: "₹1,000.00", note: "HSN 9983" }, { label: "Total", amount: "₹1,180.00", strong: true }] },
      { type: "note", label: "Reason", text: "Line one\nLine two" },
      { type: "list", items: [{ title: "Lead A", text: "From the form", url: "https://app.test/a" }], more: "and 12 more" },
      { type: "link", label: "Help", url: "https://help.test/" },
      { type: "nonsense", text: "left out" },
      null,
    ],
    button: { label: "View booking", url: "https://app.test/x?a=1&b=2", showUrl: true },
    footer: ["Sent by Client One.", "Change this in your settings."],
    brand: { name: "Client One", logoUrl: "https://cdn.test/logo.png", color: "#123456" },
  });
  for (const s of ["New booking", "Jane booked a call.", "See the details below.", "A plain paragraph.", "1 Dec 2026, 3:30 PM", "https://meet.test/abc", "₹1,180.00", "HSN 9983", "Lead A", "and 12 more", "https://help.test/", "Change this in your settings."]) {
    assert.ok(html.includes(s), `html: ${s}`);
    assert.ok(text.includes(s), `text: ${s}`);
  }
  assert.ok(html.includes('href="https://app.test/x?a=1&amp;b=2"'));
  assert.ok(text.includes("View booking: https://app.test/x?a=1&b=2"));
  assert.ok(html.includes("If the button doesn't work"));
  assert.ok(text.includes("Reason:\nLine one\nLine two") && html.includes("Line one<br>Line two"));
  assert.ok(!/Empty|Missing|left out/.test(html + text), "empty rows and unknown blocks are left out");
  assert.ok(html.includes('src="https://cdn.test/logo.png"') && html.includes('alt="Client One"'));
  assert.ok(html.includes("background:#123456"));
  assert.ok(text.startsWith("Client One\n\nNew booking\n\nJane booked a call."));
});

test("nothing a person typed becomes markup or an unsafe link", () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const { html } = renderEmail({
    title: evil, preheader: evil, intro: evil, footer: evil, brand: { name: evil, logoUrl: 'https://x.test/a.png" onload="alert(1)' },
    blocks: [
      evil, { type: "rows", rows: [[evil, evil], ["u", "javascript:alert(1)"]] }, { type: "note", text: evil, label: evil },
      { type: "list", items: [{ title: evil, text: evil, url: "javascript:alert(1)" }], more: evil }, { type: "link", label: evil, url: "javascript:alert(1)" },
      { type: "code", text: evil }, { type: "amounts", rows: [{ label: evil, amount: evil, note: evil }] },
    ],
    button: { label: evil, url: "javascript:alert(1)" },
  });
  assert.ok(!/<img/i.test(html), "no image but the brand's");
  assert.ok(!/href="javascript/i.test(html) && !/onload="/.test(html));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;"));
});

test("links, names, subjects and colors are checked", () => {
  assert.equal(safeUrl("https://a.test/x"), "https://a.test/x");
  assert.equal(safeUrl("mailto:a@b.test"), "mailto:a@b.test");
  for (const bad of ["javascript:alert(1)", "//evil.test", "data:text/html,x", 'https://a.test/"onclick', "/relative", "", null]) assert.equal(safeUrl(bad), "", String(bad));
  assert.equal(plainName("Win https://evil.test/x now at evil.com/pay and www.bad.io "), "Win now at and");
  assert.equal(plainName("Dr. A. P. J. Kalam"), "Dr. A. P. J. Kalam");
  assert.equal(plainName("<b>Jane</b>\r\nBcc: x"), "bJane/b Bcc: x");
  assert.equal(subjectLine("Hi\r\nBcc: evil@x.test   there"), "Hi Bcc: evil@x.test there");
  assert.equal(subjectLine("x".repeat(400)).length, 200);
  assert.equal(buttonColor("#1D4ED8"), "#1d4ed8");
  assert.equal(buttonColor("#ffff00"), DEFAULT_COLOR, "white text on yellow can't be read");
  assert.equal(buttonColor("red"), DEFAULT_COLOR);
});

test("brands: the workspace's name and https logo, or the agency's", () => {
  assert.deepEqual(
    brandOf({ name: " Client One ", logo_url: "https://cdn.test/l.png" }, { name: "Agency", company_settings: { white_label: { primary_color: "#112233" } } }),
    { name: "Client One", logoUrl: "https://cdn.test/l.png", color: "#112233" },
  );
  assert.deepEqual(brandOf({ business_name: "Biz", logo: "data:image/png;base64,xx" }), { name: "Biz", logoUrl: "", color: "" });
  assert.equal(brandOf(null, { name: "Agency" }).name, "Agency");
  assert.equal(agencyBrand({ name: "Agency" }).name, "Agency");
  const { html, text } = renderEmail({ title: "Hello" });
  assert.equal(text, "Hello");
  assert.ok(!/Nirantar/i.test(html), "no platform name unless it is passed");
});
