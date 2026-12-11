/**
 * The Conversations email composer's pure parts (src/lib/emailComposerModel.js): links, images, plain text -> editor
 * HTML, the From choices (own mailbox, the sub-account's verified senders, the default), the remembered choice and what
 * the send call gets.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseEmailList,
  linkHref, absoluteUrl, textToHtml, addressOn, fromChoices, allowedWorkspaceFrom, initialFrom, fromPayload, loadLastFrom, rememberFrom,
} from "../src/lib/emailComposerModel.js";

test("links: https added, email -> mailto, anything else refused", () => {
  assert.equal(linkHref("example.com/offer"), "https://example.com/offer");
  assert.equal(linkHref("https://a.test/x?y=1"), "https://a.test/x?y=1");
  assert.equal(linkHref("sam@brand.test"), "mailto:sam@brand.test");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "", "two words", "localhost", "ftp://a.test/x"]) assert.equal(linkHref(bad), null, bad);
});

test("images: absolute http(s) only; uploads become absolute", () => {
  assert.equal(absoluteUrl("/api/v1/files/accounts/S1/a.png", "https://crm.test"), "https://crm.test/api/v1/files/accounts/S1/a.png");
  assert.equal(absoluteUrl("https://cdn.test/a.png"), "https://cdn.test/a.png");
  assert.equal(absoluteUrl("javascript:x", "https://crm.test"), null);
  assert.equal(absoluteUrl(""), null);
});

test("plain text -> editor HTML: escaped, one line per block, empty lines kept", () => {
  assert.equal(textToHtml("Hi <b>\n\nBye & co"), "<div>Hi &lt;b&gt;</div><div><br></div><div>Bye &amp; co</div>");
  assert.equal(textToHtml(""), "");
});

const options = { defaultFrom: "no-reply@inasuitcase.com", saved: "info@brand.test", domains: ["brand.test"], own: false };
const mailboxes = [{ provider: "google", email: "me@gmail.test", label: "Gmail" }];

test("From choices: mailbox first, then the sub-account's sender, then the default; verified domains only", () => {
  const c = fromChoices(mailboxes, options);
  assert.deepEqual(c.map((x) => `${x.kind}:${x.email}`), ["mailbox:me@gmail.test", "workspace:info@brand.test", "workspace:no-reply@inasuitcase.com"]);
  assert.equal(addressOn("Sales.Team", "brand.test"), "sales.team@brand.test");
  assert.equal(addressOn("bad name", "brand.test"), null);
  assert.equal(addressOn("a..b", "brand.test"), null);
  assert.equal(allowedWorkspaceFrom("sales@brand.test", options), true);
  assert.equal(allowedWorkspaceFrom("sales@other.test", options), false);
  assert.equal(allowedWorkspaceFrom("boss@inasuitcase.com", options), false, "only the platform default on the platform domain");
});

test("From: remembered per person and sub-account; the start choice; what the send gets", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const c = fromChoices(mailboxes, options);
  assert.equal(initialFrom(c, options, null, "google").email, "me@gmail.test");
  assert.equal(initialFrom(fromChoices([], options), options, null).email, "info@brand.test");
  rememberFrom("u1", "S1", { kind: "workspace", email: "sales@brand.test", name: "Sales" }, storage);
  const last = loadLastFrom("u1", "S1", storage);
  assert.equal(loadLastFrom("u2", "S1", storage), null);
  const start = initialFrom(c, options, last, "google");
  assert.deepEqual([start.email, start.name], ["sales@brand.test", "Sales"]);
  assert.equal(initialFrom(c, { ...options, domains: [] }, last).email, "me@gmail.test", "a domain no longer verified is not reused");
  assert.deepEqual(fromPayload(start), { transport: "workspace", from: "sales@brand.test", senderName: "Sales" });
  assert.deepEqual(fromPayload({ kind: "mailbox", provider: "google", email: "me@gmail.test", name: "" }), { mailboxProvider: "google" });
  assert.deepEqual(fromPayload(null), {});
});

test("CC / BCC: a typed list becomes addresses, without repeats; what is not an address is named", () => {
  assert.deepEqual(parseEmailList("a@x.com, b@y.com;A@x.com <c@z.com>"), { emails: ["a@x.com", "b@y.com", "c@z.com"], bad: [] });
  assert.deepEqual(parseEmailList("a@x.com, nope"), { emails: ["a@x.com"], bad: ["nope"] });
  assert.deepEqual(parseEmailList(""), { emails: [], bad: [] });
});
