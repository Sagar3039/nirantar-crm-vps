/** Received email parser (src/lib/inboundMime.js): message shapes mail clients really send, and hostile input. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseInboundMime, htmlToText, decodeWords, parseParams, parseAddresses, messageIds, LIMITS } = require("../src/lib/inboundMime");

const mail = (lines) => Buffer.from(lines.join("\r\n"), "utf8");
const b64 = (s) => Buffer.from(s).toString("base64");
const HEAD = ["From: Ann Lee <Ann@X.com>", "To: reply+tok@in.example.com", "Subject: Re: Quote", "Message-ID: <m1@x.com>", "MIME-Version: 1.0"];

test("plain text message: headers, folding, addresses, ids", () => {
  const p = parseInboundMime(mail([
    "Return-Path: <ann@x.com>", "From: \"Lee, Ann\" <Ann@X.com>", "To: Team <reply+tok@in.example.com>, b@y.com", "Cc: c@z.com",
    "Subject: Re: a subject", "\tthat goes on", " and on", "Message-ID:", " <m1@x.com>", "In-Reply-To: <a@crm>", "References: <root@crm>", " <a@crm>",
    "Date: Thu, 26 Nov 2026 10:00:00 +0530", "", "Yes please", "", "Ann",
  ]));
  assert.equal(p.subject, "Re: a subject that goes on and on");
  assert.deepEqual(p.from, { address: "ann@x.com", name: "Lee, Ann" });
  assert.deepEqual(p.to, ["reply+tok@in.example.com", "b@y.com"]);
  assert.deepEqual(p.cc, ["c@z.com"]);
  assert.equal(p.messageId, "<m1@x.com>");
  assert.equal(p.inReplyTo, "<a@crm>");
  assert.deepEqual(p.references, ["<root@crm>", "<a@crm>"]);
  assert.equal(p.header("DATE"), "Thu, 26 Nov 2026 10:00:00 +0530");
  assert.equal(p.header("x-none"), "");
  assert.equal(p.text, "Yes please\n\nAnn");
  assert.equal(p.html, "");
  assert.deepEqual(p.attachments, []);
  assert.equal(p.truncated, false);
});

test("bare LF line endings, an mbox line and leading blank lines", () => {
  const p = parseInboundMime("\n\nFrom ann@x.com Thu Nov 26\nFrom: ann@x.com\nSubject: Hi\n\nBody\nline 2\n");
  assert.equal(p.from.address, "ann@x.com");
  assert.equal(p.subject, "Hi");
  assert.equal(p.text, "Body\nline 2");
});

test("RFC 2047: Q and B words, split characters, mixed charsets, spaces between words", () => {
  assert.equal(decodeWords("=?UTF-8?Q?Caf=C3=A9_au_lait?="), "Café au lait");
  assert.equal(decodeWords("=?iso-8859-1?q?Caf=E9?= today"), "Café today");
  assert.equal(decodeWords(`=?utf-8?B?${b64("नमस्ते")}?=`), "नमस्ते");
  const bytes = Buffer.from("नमस्ते");
  const cut = (a, b) => `=?utf-8?B?${bytes.subarray(a, b).toString("base64")}?=`;
  assert.equal(decodeWords(`${cut(0, 4)} ${cut(4, 7)}\t${cut(7, bytes.length)}`), "नमस्ते", "characters split over words");
  assert.equal(decodeWords("=?utf-8?q?a?= =?iso-8859-1?q?=E9?= b"), "aé b");
  assert.equal(decodeWords("=?utf-8*en?q?hello?="), "hello", "language tag");
  assert.equal(decodeWords("=?no-such-charset?q?caf=C3=A9?="), "café", "unknown charset: UTF-8 when it is UTF-8");
  assert.equal(decodeWords("price =?= ok"), "price =?= ok");
  const p = parseInboundMime(mail([`From: =?UTF-8?B?${b64("अमित")}?= <amit@x.in>`, `Subject: =?UTF-8?B?${b64("Re: कोटेशन")}?=`, "", "ok"]));
  assert.equal(p.from.name, "अमित");
  assert.equal(p.subject, "Re: कोटेशन");
});

test("raw 8-bit headers: UTF-8, else Windows-1252", () => {
  assert.equal(parseInboundMime(Buffer.from("Subject: Café\n\nx", "utf8")).subject, "Café");
  assert.equal(parseInboundMime(Buffer.from("Subject: Caf\xe9\n\nx", "latin1")).subject, "Café");
});

test("quoted-printable and base64 bodies in several charsets", () => {
  const body = (charset, enc, content) => parseInboundMime(Buffer.concat([
    mail([...HEAD, `Content-Type: text/plain; charset=${charset}`, `Content-Transfer-Encoding: ${enc}`, "", ""]),
    Buffer.isBuffer(content) ? content : Buffer.from(content, "latin1"),
  ])).text;
  assert.equal(body("utf-8", "quoted-printable", "Caf=C3=A9 =E2=82=B9500 soft=\r\n break =3D end"), "Café ₹500 soft break = end");
  assert.equal(body("ISO-8859-1", "Quoted-Printable", "Caf=E9 =A3"), "Café £");
  assert.equal(body("windows-1252", "quoted-printable", "=93quoted=94 =80"), "“quoted” €");
  assert.equal(body("utf-8", "base64", b64("línea 1\r\nlínea 2")), "línea 1\nlínea 2");
  assert.equal(body("utf-8", "BASE64", `${b64("hello world, long enough").slice(0, 9)}\r\n ${b64("hello world, long enough").slice(9)}\r\n`), "hello world, long enough");
  assert.equal(body("utf-8", "base64", `${b64("joined ")}\r\n${b64("pieces")}`), "joined pieces", "padding in the middle");
  assert.equal(body("shift_jis", "8bit", Buffer.from([0x82, 0xb1, 0x82, 0xf1])), "こん");
  assert.equal(body("us-ascii", "8bit", Buffer.from("नमस्ते")), "नमस्ते", "mislabelled UTF-8");
  assert.equal(body("\"utf-8\"", "7bit", "plain"), "plain");
  assert.equal(body("x-nonsense", "8bit", Buffer.from("Café")), "Café");
  assert.equal(body("utf-8", "8bit", Buffer.from([0x43, 0x61, 0x66, 0xe9])), "Café", "not the UTF-8 it claims");
  assert.equal(body("utf-8", "quoted-printable", "broken =ZZ and = tail="), "broken =ZZ and = tail");
  assert.equal(body("utf-8", "x-unknown-encoding", "as is"), "as is");
});

test("multipart/alternative: text and HTML of the same message", () => {
  const p = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/alternative; boundary=\"=_b1\"", "", "This is a multi-part message.", "--=_b1",
    "Content-Type: text/plain; charset=utf-8", "", "Hello", "--=_b1", "Content-Type: text/html; charset=utf-8", "", "<p>Hello</p>", "--=_b1--", "",
  ]));
  assert.equal(p.text, "Hello");
  assert.equal(p.html, "<p>Hello</p>");
});

test("HTML only (and an empty text part): the text comes from the HTML", () => {
  const only = parseInboundMime(mail([...HEAD, "Content-Type: text/html; charset=utf-8", "", "<html><head><title>T</title><style>p{}</style></head><body><p>Hi&nbsp;<b>there</b></p><p>Line 2</p></body></html>"]));
  assert.equal(only.text, "Hi there\n\nLine 2");
  const empty = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/alternative; boundary=b", "", "--b", "Content-Type: text/plain", "", "   ", "--b", "Content-Type: text/html", "", "<div>From HTML</div>", "--b--",
  ]));
  assert.equal(empty.text, "From HTML");
});

test("Outlook / Gmail shape: mixed > related > alternative, inline image, real attachment", () => {
  const p = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/mixed;", "\tboundary=\"outer\"", "", "--outer", "Content-Type: multipart/related; boundary=\"rel\"; type=\"multipart/alternative\"", "",
    "--rel", "Content-Type: multipart/alternative; boundary=\"alt\"", "", "--alt", "Content-Type: text/plain; charset=\"utf-8\"", "Content-Transfer-Encoding: quoted-printable", "",
    "See =E2=9C=93", "--alt", "Content-Type: text/html", "", "<p>See ✓ <img src=\"cid:image001.png@01\"></p>", "--alt--", "",
    "--rel", "Content-Type: image/png; name=\"image001.png\"", "Content-Disposition: inline; filename=\"image001.png\"", "Content-ID: <image001.png@01>", "Content-Transfer-Encoding: base64", "", b64("PNG"), "--rel--", "",
    "--outer", "Content-Type: application/pdf; name=\"quote.pdf\"", "Content-Disposition: attachment; filename=\"quote.pdf\"; size=4", "Content-Transfer-Encoding: base64", "", b64("%PDF"), "--outer--", "", "epilogue",
  ]));
  assert.equal(p.text, "See ✓");
  assert.deepEqual(p.attachments.map((a) => [a.name, a.contentType, a.inline, a.contentId, a.data.toString()]), [
    ["image001.png", "image/png", true, "image001.png@01", "PNG"],
    ["quote.pdf", "application/pdf", false, "", "%PDF"],
  ]);
});

test("Apple Mail shape: text, picture, text in one mixed message; text footers of a list", () => {
  const p = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/mixed; boundary=m", "", "--m", "Content-Type: text/plain; charset=utf-8", "", "Before", "--m",
    "Content-Type: image/jpeg; name=a.jpg", "Content-Disposition: inline; filename=a.jpg", "Content-Transfer-Encoding: base64", "", b64("JPG"), "--m", "Content-Type: text/plain", "", "After", "--m--",
  ]));
  assert.equal(p.text, "Before\n\nAfter");
  assert.equal(p.attachments.length, 1);
  const list = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/mixed; boundary=m", "", "--m", "Content-Type: text/html", "", "<p>The message</p>", "--m", "Content-Type: text/plain", "", "List footer", "--m--",
  ]));
  assert.equal(list.text, "The message\n\nList footer", "an HTML part next to a text part is not lost");
});

test("attachment names: RFC 2231, continuations, encoded words, no name, unsafe names", () => {
  assert.equal(parseParams("attachment; filename*=UTF-8''%E2%82%AC%20rates.pdf").params.filename, "€ rates.pdf");
  assert.equal(parseParams("attachment; filename*0*=utf-8'en'%E2%82%AC%20; filename*1=\"long name\"; filename*2*=%2Epdf").params.filename, "€ long name.pdf");
  assert.equal(parseParams("attachment; filename=\"old.txt\"; filename*=iso-8859-1''caf%E9.txt").params.filename, "café.txt", "the extended name wins");
  assert.equal(parseParams("attachment; filename=\"=?utf-8?q?r=C3=A9sum=C3=A9.pdf?=\"").params.filename, "résumé.pdf");
  assert.equal(parseParams("attachment; filename=\"semi;colon\\\"quote.txt\"").params.filename, "semi;colon\"quote.txt");
  assert.deepEqual({ ...parseParams("Text/Plain (comment); Charset=UTF-8 (x); __proto__=1; constructor=2").params, value: 1 }, { charset: "UTF-8", constructor: "2", ["__proto__"]: "1", value: 1 });
  const file = (headers) => parseInboundMime(mail([...HEAD, "Content-Type: multipart/mixed; boundary=m", "", "--m", ...headers, "", "data", "--m--"])).attachments[0];
  assert.equal(file(["Content-Type: image/png"]).name, "attachment-1.png");
  assert.equal(file(["Content-Type: application/x-thing", "Content-Disposition: attachment"]).name, "attachment-1.bin");
  assert.equal(file(["Content-Type: application/pdf", "Content-Disposition: attachment; filename=\"../../etc/pass\\\\wd.pdf\""]).name, ".._.._etc_pass_wd.pdf");
  assert.equal(file([`Content-Type: application/pdf; name="inv${String.fromCodePoint(0x202e)}fdp.exe"`]).name, "invfdp.exe", "no direction marks");
  assert.equal(file(["Content-Type: text/plain", "Content-Disposition: attachment; filename=notes.txt"]).data.toString(), "data", "an attached text file is a file, not the message");
  assert.equal(file(["Content-Type: text/calendar; method=REQUEST"]).name, "attachment-1.ics");
});

test("a text body that only carries a name parameter stays the message", () => {
  const p = parseInboundMime(mail([...HEAD, "Content-Type: text/plain; name=\"msg.txt\"", "", "The body"]));
  assert.equal(p.text, "The body");
  assert.equal(p.attachments.length, 0);
});

test("forwarded message, delivery report, signed message", () => {
  const fwd = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/mixed; boundary=m", "", "--m", "Content-Type: text/plain", "", "FYI", "--m", "Content-Type: message/rfc822", "", "From: z@z.com", "Subject: Inner", "", "Inner body", "--m--",
  ]));
  assert.equal(fwd.text, "FYI", "the forwarded message is a file");
  assert.equal(fwd.attachments[0].name, "attachment-1.eml");
  assert.match(fwd.attachments[0].data.toString(), /Inner body/);
  const report = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/report; report-type=delivery-status; boundary=r", "", "--r", "Content-Type: text/plain", "", "Could not deliver.", "--r",
    "Content-Type: message/delivery-status", "", "Action: failed", "--r", "Content-Type: text/rfc822-headers", "", "Subject: x", "--r--",
  ]));
  assert.equal(report.text, "Could not deliver.");
  assert.equal(report.attachments.length, 0);
  assert.match(report.contentType, /report-type=delivery-status/);
  const signed = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/signed; protocol=\"application/pkcs7-signature\"; boundary=s", "", "--s", "Content-Type: text/plain", "", "Signed text", "--s",
    "Content-Type: application/pkcs7-signature; name=smime.p7s", "Content-Transfer-Encoding: base64", "", b64("sig"), "--s--",
  ]));
  assert.equal(signed.text, "Signed text");
  assert.equal(signed.attachments.length, 0);
});

test("format=flowed lines are joined; quotes and the signature line are not", () => {
  const p = parseInboundMime(mail([
    ...HEAD, "Content-Type: text/plain; charset=utf-8; format=flowed", "", "This is one ", "paragraph.", " indented", "> quoted ", "reply below", "-- ", "Ann",
  ]));
  assert.equal(p.text, "This is one paragraph.\nindented\n> quoted \nreply below\n-- \nAnn");
  const del = parseInboundMime(mail([...HEAD, "Content-Type: text/plain; format=flowed; delsp=yes", "", "日本 ", "語"]));
  assert.equal(del.text, "日本語");
});

test("malformed multiparts still give their text", () => {
  const cases = {
    "no closing boundary": ["Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: text/plain", "", "kept"],
    "boundary parameter missing": ["Content-Type: multipart/alternative", "", "--XyZ", "Content-Type: text/plain", "", "kept", "--XyZ--"],
    "no parts at all": ["Content-Type: multipart/mixed; boundary=zzz", "", "kept"],
    "part without its blank line": ["Content-Type: multipart/mixed; boundary=b", "", "--b", "kept", "--b--"],
    "boundary with trailing blanks": ["Content-Type: multipart/mixed; boundary=\"b\"", "", "--b  ", "", "kept", "--b--  "],
    "unquoted boundary with odd characters": ["Content-Type: multipart/mixed; boundary=----=_Part_1.2", "", "------=_Part_1.2", "", "kept", "------=_Part_1.2--"],
    "unknown content type": ["Content-Type: nonsense", "", "kept"],
  };
  for (const [name, lines] of Object.entries(cases)) assert.equal(parseInboundMime(mail([...HEAD, ...lines])).text, "kept", name);
  // A boundary that only starts like another one, and one inside a line, do not split.
  const nested = parseInboundMime(mail([
    ...HEAD, "Content-Type: multipart/mixed; boundary=b", "", "--b", "Content-Type: text/plain", "", "one --b two", "--bb three", "--b--",
  ]));
  assert.equal(nested.text, "one --b two\n--bb three");
});

test("htmlToText: structure, entities, hidden content, pre, unfinished markup", () => {
  assert.equal(htmlToText("<p>Hi&nbsp;<b>there</b></p><script>x()</script>"), "Hi there");
  assert.equal(htmlToText("<div>Hi</div><div><br></div><div>There &amp; <i>you</i></div><ul><li>One</li><li>Two</li></ul>"), "Hi\n\nThere & you\n- One\n- Two");
  assert.equal(htmlToText("A<br>B<BR/>C"), "A\nB\nC");
  assert.equal(htmlToText("<table><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></table>"), "A B\nC");
  assert.equal(htmlToText("<pre>a\n  b\nc</pre>"), "a\nb\nc");
  assert.equal(htmlToText("&#8377;500 &#x2713; &eacute; &bogus; &#0; &#xD800; &lt;b&gt;"), "₹500 ✓ é &bogus;   <b>");
  assert.equal(htmlToText("<!-- gone --><STYLE>p{}</STYLE ><TITLE>t</title>x<template>y</template>"), "x");
  assert.equal(htmlToText("5 < 6 and <notclosed"), "5 < 6 and");
  assert.equal(htmlToText("<style>never closed <p>x"), "");
  assert.equal(htmlToText(null), "");
});

test("addresses and message ids: hostile and odd values", () => {
  assert.deepEqual(parseAddresses("undisclosed-recipients:;"), []);
  assert.deepEqual(parseAddresses("Team: a@b.co, \"X\" <c@d.co>;").map((a) => a.address), ["a@b.co", "c@d.co"]);
  assert.deepEqual(parseAddresses("John (Sales) <j@x.com>")[0], { address: "j@x.com", name: "John" });
  assert.deepEqual(parseAddresses("\"unclosed <j@x.com>").map((a) => a.address), ["j@x.com"]);
  assert.deepEqual(parseAddresses("a@b@c, <>, <x>, @y.com, z@"), []);
  assert.equal(parseAddresses("victim@x.com <attacker@y.com>")[0].address, "attacker@y.com");
  assert.equal(parseAddresses(Array(500).fill("a@b.co").join(",")).length, 100);
  assert.deepEqual(messageIds("<a@b> junk <c d> <e@f>"), ["<a@b>", "<e@f>"]);
  assert.equal(messageIds(Array.from({ length: 300 }, (_, i) => `<${i}@x>`).join(" ")).length, 100);
});

test("limits: parts, depth, attachments, body and header size", () => {
  const many = ["Content-Type: multipart/mixed; boundary=b", ""];
  for (let i = 0; i < 400; i++) many.push("--b", "Content-Type: application/pdf; name=f.pdf", "", "x");
  const p = parseInboundMime(mail([...HEAD, ...many, "--b--"]));
  assert.equal(p.attachments.length, LIMITS.attachments);
  assert.equal(p.truncated, true);

  let inner = "Content-Type: text/plain\r\n\r\ndeep";
  for (let i = 0; i < 60; i++) inner = `Content-Type: multipart/mixed; boundary=b${i}x\r\n\r\n--b${i}x\r\n${inner}\r\n--b${i}x--`;
  const deep = parseInboundMime(Buffer.from(inner));
  assert.equal(deep.truncated, true);
  assert.equal(deep.text, "");

  const big = parseInboundMime(Buffer.concat([mail([...HEAD, "Content-Type: text/plain; charset=utf-8", "", ""]), Buffer.from("é".repeat(LIMITS.textBytes))]));
  assert.equal(big.truncated, true);
  assert.ok(big.text.length <= LIMITS.textBytes && big.text.startsWith("ééé"));

  const headers = parseInboundMime(Buffer.from(`${"X-A: b\r\n".repeat(50000)}Subject: late\r\n\r\nbody`));
  assert.equal(headers.truncated, true);
  assert.equal(headers.text, "body");
  const huge = parseInboundMime(Buffer.from(`Subject: ${"a".repeat(2 * LIMITS.headerBytes)}\r\n\r\nbody`));
  assert.ok(huge.subject.length <= 1000);
  assert.equal(huge.text, "body");
});

test("hostile input is read in linear time", () => {
  const n = 400000;
  const part = (body, type = "text/html") => Buffer.from(`Content-Type: ${type}; boundary=b\r\n\r\n${body}`);
  const cases = [
    part("<".repeat(n)), part("<a ".repeat(n / 4)), part("<style>".repeat(n / 8)), part("<!--".repeat(n / 4)), part("&".repeat(n)), part("<p>".repeat(n / 4)),
    part(" ".repeat(n)), part("<b>".repeat(n / 4) + ">"), part("--b".repeat(n / 4), "multipart/mixed"), part("\n--b".repeat(n / 4), "multipart/mixed"),
    part("\n--b\n\n".repeat(n / 8), "multipart/mixed"), Buffer.from(`Subject: ${"=?".repeat(n / 4)}\r\n\r\nx`), Buffer.from(`Subject: ${"=?a?q?".repeat(n / 8)}\r\n\r\nx`),
    Buffer.from(`From: ${"<".repeat(60000)}\r\n\r\nx`), Buffer.from(`From: ${"(".repeat(60000)}\r\n\r\nx`), Buffer.from(`References: ${"<".repeat(60000)}\r\n\r\nx`),
    Buffer.from(`Content-Type: ${";a=".repeat(20000)}\r\n\r\nx`), Buffer.from(`Content-Type: text/plain;${" a*0*=%".repeat(8000)}\r\n\r\nx`),
    Buffer.from(`Content-Transfer-Encoding: base64\r\n\r\n${"A=".repeat(n)}`), Buffer.from(`Content-Transfer-Encoding: quoted-printable\r\n\r\n${"= ".repeat(n)}`),
    Buffer.from("\r".repeat(n)), Buffer.from("\n".repeat(n)), Buffer.from(" \n".repeat(n)), Buffer.from(":".repeat(n)), Buffer.from("a:\n ".repeat(n / 4)),
  ];
  for (const [i, raw] of cases.entries()) {
    const started = Date.now();
    const p = parseInboundMime(raw);
    assert.equal(typeof p.text, "string");
    assert.ok(Date.now() - started < 4000, `case ${i} took ${Date.now() - started} ms`);
  }
});

test("random damage never throws, loops or returns anything but strings and buffers", () => {
  let seed = 42;
  const rnd = (max) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % max; };
  const base = mail([
    `From: =?UTF-8?B?${b64("अमित")}?= <amit@x.in>`, "To: reply+abc@in.x.com", "Subject: =?utf-8?q?Re=3A_x?=", "Message-ID: <m1@x.in>", "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=\"outer\"", "", "--outer", "Content-Type: multipart/alternative; boundary=alt", "", "--alt", "Content-Type: text/plain; charset=iso-8859-1; format=flowed",
    "Content-Transfer-Encoding: quoted-printable", "", "Caf=E9 soft=", " break", "--alt", "Content-Type: text/html; charset=utf-8", "", "<p>Caf&eacute;</p><img src=cid:x>", "--alt--", "--outer",
    "Content-Type: application/pdf", "Content-Disposition: attachment; filename*0*=utf-8''r%C3%A9; filename*1=s.pdf", "Content-Transfer-Encoding: base64", "", b64("%PDF"), "--outer--",
  ]);
  const junk = [0, 10, 13, 9, 32, 34, 39, 40, 45, 58, 59, 60, 61, 62, 63, 92, 128, 195, 255];
  for (let i = 0; i < 4000; i++) {
    const buf = Buffer.from(base);
    for (let k = 0, hits = 1 + rnd(25); k < hits; k++) buf[rnd(buf.length)] = rnd(3) ? junk[rnd(junk.length)] : rnd(256);
    const cut = rnd(4) ? buf : buf.subarray(0, rnd(buf.length));
    const p = parseInboundMime(rnd(3) ? cut : Buffer.concat([cut, buf.subarray(rnd(buf.length))]));
    for (const key of ["subject", "date", "messageId", "inReplyTo", "text", "html"]) assert.equal(typeof p[key], "string", key);
    assert.ok(Array.isArray(p.to) && Array.isArray(p.references));
    for (const a of p.attachments) assert.ok(Buffer.isBuffer(a.data) && typeof a.name === "string" && a.name && typeof a.contentType === "string");
    assert.ok(p.text.isWellFormed() && p.subject.isWellFormed());
  }
  for (const odd of [null, undefined, "", Buffer.alloc(0), Buffer.from([0]), "no headers at all", 42]) assert.equal(typeof parseInboundMime(odd).text, "string");
});
