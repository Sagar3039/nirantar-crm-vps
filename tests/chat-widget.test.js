/**
 * Website chat widget: the settings model (src/components/settings/subaccount/chatWidgetModel.js) agrees with the
 * server (functions/src/conversations/liveChatHelpers.js), embed snippet / site injection, and static checks on the
 * rules, the public loader + chat window and the hosting config.
 * Run: node --test tests/chat-widget.test.js
 */
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  normalizeWidget, isWithinBusinessHours, contrastText, hostOf, parseDomains, validateWidget, widgetDocFromForm,
  newWidget, embedSnippet, loaderUrl, frameUrl, chatApiBase, chatEnv, injectChatWidget, defaultBusinessHours,
} from "../src/components/settings/subaccount/chatWidgetModel.js";

const require = createRequire(import.meta.url);
const server = require("../functions/src/conversations/liveChatHelpers.js");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

// ---------------------------------------------------------------------------------------------- parity

const SAMPLES = [
  {},
  { color: "#ABCDEF", position: "left", title: "  Talk\nto us ", ask_mode: "before", collect: { name: "required", email: "bogus", phone: "off" } },
  { agent_avatar_url: "http://insecure.example/a.png", allowed_domains: ["https://Shop.Acme.com/x", "*.acme.org", "not a domain", "acme.org"] },
  { enabled: false, show_on_sites: true, show_branding: false, welcome_message: "Hi\r\n\u0007there", business_hours: { enabled: true, timezone: "Nowhere/Land", days: { mon: { open: true, start: "25:00", end: "18:30" } } } },
];

test("the settings page normalises widgets exactly like the server", () => {
  for (const s of SAMPLES) assert.deepEqual(normalizeWidget(s), server.normalizeWidget(s), JSON.stringify(s));
});

test("business hours, contrast and host parsing agree with the server", () => {
  const bh = { enabled: true, timezone: "Asia/Kolkata", days: { ...defaultBusinessHours().days, sat: { open: true, start: "20:00", end: "03:00" } } };
  for (const iso of ["2026-11-16T04:00:00Z", "2026-11-16T12:00:00Z", "2026-11-21T16:00:00Z", "2026-11-21T22:00:00Z", "2026-11-22T10:00:00Z"]) {
    assert.equal(isWithinBusinessHours(bh, new Date(iso)), server.isWithinBusinessHours(bh, new Date(iso)), iso);
  }
  for (const c of ["#000000", "#ffffff", "#2563eb", "#fde047", "#16a34a", "bad"]) assert.equal(contrastText(c), server.contrastText(c), c);
  for (const h of ["https://www.Acme.com:8443/a?b", "acme.com/path", "*.acme.com", "localhost", "exa mple.com", ""]) assert.equal(hostOf(h), server.hostOf(h), h);
});

// ---------------------------------------------------------------------------------------------- model

test("allowed websites box: one per line or commas, de-duplicated, bad entries reported", () => {
  assert.deepEqual(parseDomains("acme.com\nhttps://shop.acme.com/x, acme.com\n\n bad_domain!! "), { domains: ["acme.com", "shop.acme.com"], invalid: ["bad_domain!!"] });
  assert.deepEqual(parseDomains(""), { domains: [], invalid: [] });
});

test("validation: required basics, https avatar, domains and business hours", () => {
  const ok = { ...newWidget("s1", "ag1"), domains_text: "" };
  assert.deepEqual(validateWidget(ok), {});
  const bad = validateWidget({ ...ok, name: " ", color: "blue", title: "", agent_avatar_url: "http://x.com/a.png", domains_text: "acme.com, ???" });
  assert.deepEqual(Object.keys(bad).sort(), ["agent_avatar_url", "color", "domains", "name", "title"]);
  const closed = Object.fromEntries(Object.entries(defaultBusinessHours().days).map(([k, d]) => [k, { ...d, open: false }]));
  assert.ok(validateWidget({ ...ok, business_hours: { enabled: true, timezone: "UTC", days: closed } }).hours);
  assert.ok(validateWidget({ ...ok, business_hours: { enabled: true, timezone: "Nowhere/Land", days: defaultBusinessHours().days } }).timezone);
});

test("what is saved: sanitised, domains parsed, tenant ids never sent on update", () => {
  const doc = widgetDocFromForm({ ...newWidget("s1", "ag1"), color: "#FF0000", domains_text: "acme.com\nwww.acme.org" });
  assert.equal(doc.color, "#ff0000");
  assert.deepEqual(doc.allowed_domains, ["acme.com", "www.acme.org"]);
  assert.ok(!("sub_account_id" in doc) && !("agency_id" in doc) && !("domains_text" in doc));
  const fresh = newWidget("s1", null, { timezone: "Europe/Berlin" });
  assert.equal(fresh.sub_account_id, "s1");
  assert.equal(fresh.agency_id, null);
  assert.equal(fresh.business_hours.timezone, "Europe/Berlin");
  assert.equal(fresh.enabled, true);
});

test("embed snippet and URLs: production is clean, the emulator adds its flags", () => {
  assert.equal(embedSnippet("https://nirantarcrm.web.app/", "w1"), '<script src="https://nirantarcrm.web.app/widget/chat.js?w=w1" async></script>');
  assert.equal(loaderUrl("http://localhost:5173", "w1", { emulator: true, projectId: "demo-nirantar" }), "http://localhost:5173/widget/chat.js?w=w1&emu=1&project=demo-nirantar");
  assert.equal(frameUrl("https://app.x.com", "w 1", { projectId: "staging-crm" }), "https://app.x.com/widget/frame.html?w=w%201&project=staging-crm");
  assert.equal(chatApiBase({ appOrigin: "https://crm.example.com" }), "https://crm.example.com/api/v1/public/chat");
  assert.equal(chatApiBase({ apiUrl: "https://api.example.com/", appOrigin: "https://x.y" }), "https://api.example.com/v1/public/chat");
  assert.deepEqual(chatEnv({ VITE_USE_FIREBASE_EMULATOR: "true", VITE_FIREBASE_PROJECT_ID: "demo-nirantar" }), { emulator: true, projectId: "demo-nirantar" });
  assert.deepEqual(chatEnv({}), { emulator: false, projectId: "nirantarcrm" });
});

test("published sites: the loader is added once, only when the sub-account shows a widget on its sites", async () => {
  const appended = [];
  const doc = { createElement: () => ({}), body: { appendChild: (s) => appended.push(s) } };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return url.includes("account=s1") ? { ok: true, json: async () => ({ widget_id: "w1" }) } : { ok: false, json: async () => ({}) };
  };
  assert.equal(await injectChatWidget("s1", { appOrigin: "https://nirantarcrm.web.app", env: {}, fetchImpl, doc }), "w1");
  assert.equal(appended.length, 1);
  assert.equal(appended[0].src, "https://nirantarcrm.web.app/widget/chat.js?w=w1");
  assert.equal(appended[0].async, true);
  assert.equal(calls[0], "https://nirantarcrm.web.app/api/v1/public/chat/site?account=s1");
  assert.equal(await injectChatWidget("s1", { appOrigin: "https://nirantarcrm.web.app", env: {}, fetchImpl, doc }), null, "once per page");
  assert.equal(await injectChatWidget("s9", { appOrigin: "https://nirantarcrm.web.app", env: {}, fetchImpl, doc }), null);
  assert.equal(appended.length, 1);
});

// ---------------------------------------------------------------------------------------------- static checks

const rules = read("firestore.rules").replace(/\/\/.*$/gm, "");
function block(name) {
  const m = new RegExp(`match\\s+\\/${name}\\/\\{[A-Za-z]+\\}\\s*\\{`).exec(rules);
  assert.ok(m, `no rules block for ${name}`);
  let depth = 1;
  let i = m.index + m[0].length;
  while (depth > 0 && i < rules.length) { if (rules[i] === "{") depth++; else if (rules[i] === "}") depth--; i++; }
  return rules.slice(m.index, i);
}

test("rules: chat sessions and messages are server-written; the visitor reads only their own", () => {
  const session = block("ChatSession");
  const messages = block("messages");
  for (const b of [session, messages]) {
    assert.match(b, /allow read: if isChatVisitor\(sessionId\) \|\| canReadTenantDoc\(resource\.data\);/);
    assert.match(b, /allow write: if false;/);
  }
  const fn = /function isChatVisitor\(sessionId\)\s*\{([^}]*)\}/.exec(rules);
  assert.ok(fn, "isChatVisitor() missing");
  assert.match(fn[1], /request\.auth != null && request\.auth\.token\.get\('chat_session', ''\) == sessionId/);
  assert.ok(!/get\(\/|exists\(/.test(fn[1]), "the visitor check must stay free of document reads");
});

test("rules: widgets are tenant-read and written only by people allowed to change settings", () => {
  const w = block("ChatWidget");
  assert.match(w, /allow read: if canReadTenantDoc\(resource\.data\);/);
  assert.match(w, /allow create: if canWriteTenantDoc\(request\.resource\.data, 'account_tools', 'integrations'\);/);
  assert.match(w, /allow update: if preservesTenantScope\(resource\.data, request\.resource\.data\)\s*&& canWriteTenantDoc\(resource\.data, 'account_tools', 'integrations'\);/);
  assert.match(w, /allow delete: if canFullyWriteTenantDoc\(resource\.data\);/);
});

test("loader: closed shadow root, postMessage checked by window and origin, nothing global but a registry", () => {
  const js = read("public/widget/chat.js");
  assert.match(js, /attachShadow\(\{ mode: "closed" \}\)/);
  assert.match(js, /e\.source !== frame\.contentWindow \|\| e\.origin !== FRAME_ORIGIN/);
  assert.match(js, /postMessage\(msg, FRAME_ORIGIN\)/);
  assert.ok(!/postMessage\([^)]*"\*"\)/.test(js), "the loader never posts to any origin");
  assert.match(js, /^\(function \(\) \{\s*"use strict";/m);
  assert.ok(!/document\.(head|documentElement)\.style|document\.body\.style/.test(js), "must not touch the page's styles");
});

test("chat window: own named Firebase app, pinned CDN version on the app's major, strict parent messaging, no innerHTML", () => {
  const js = read("public/widget/frame.js");
  const pkg = JSON.parse(read("package.json"));
  const major = String(pkg.dependencies.firebase).replace(/^\D*/, "").split(".")[0];
  const pinned = /FIREBASE_VERSION = "(\d+)\.(\d+)\.(\d+)"/.exec(js);
  assert.ok(pinned, "pin an exact Firebase version");
  assert.equal(pinned[1], major, "CDN Firebase major must match package.json");
  assert.match(js, /https:\/\/www\.gstatic\.com\/firebasejs\/\$\{FIREBASE_VERSION\}/);
  assert.match(js, /initializeApp\(\{ \.\.\.FIREBASE_CONFIG, projectId: PROJECT \}, "chat-widget"\)/);
  assert.match(js, /e\.source !== window\.parent/);
  assert.match(js, /e\.origin !== state\.parentOrigin/);
  assert.ok(!/innerHTML/.test(js), "messages are rendered with text nodes only");
  assert.match(js, /connectAuthEmulator/);
  assert.match(js, /connectFirestoreEmulator/);
  const cfg = read("src/lib/firebase.js");
  for (const k of ["apiKey", "appId", "messagingSenderId"]) {
    const v = new RegExp(`${k}: "([^"]+)"`).exec(cfg)[1];
    assert.ok(js.includes(v), `frame.js ${k} differs from src/lib/firebase.js`);
  }
  const html = read("public/widget/frame.html");
  assert.match(html, /<html lang="en">/);
  assert.match(html, /role="log" aria-live="polite"/);
  assert.match(html, /<label class="sr-only" for="message">Message<\/label>/);
});

test("hosting + functions wiring: /widget/** headers, endpoint in us-east1 (allowed as a new HTTPS endpoint)", () => {
  const hosting = JSON.parse(read("firebase.json")).hosting;
  const h = hosting.headers.find((x) => x.source === "/widget/**");
  assert.ok(h, "firebase.json has no /widget/** headers block");
  assert.ok(h.headers.some((x) => x.key === "Cache-Control" && /max-age=\d+/.test(x.value)));
  const regions = JSON.parse(read("functions/src/functionRegions.json"));
  // The frame and loader call the us-east1 URL, so the map must say us-east1, and index.js only lets an onRequest
  // function out of us-central1 when it's in the _http_outside_central list.
  assert.ok(regions["us-east1"].includes("chatWidgetApi"), "chatWidgetApi must be mapped to us-east1");
  assert.ok((regions._http_outside_central || []).includes("chatWidgetApi"), "chatWidgetApi must be allowed outside us-central1");
  const src = read("functions/src/conversations/liveChat.js");
  assert.match(src, /onRequest\(\s*\/\/[^\n]*\n\s*\{ region: "us-east1", cors: false/);
  assert.match(read("src/pages/public/sites/PublicSitePage.jsx"), /injectChatWidget\(/);
  assert.match(read("src/pages/account/AccountSettings.jsx"), /tab === "chat-widget"/);
});
