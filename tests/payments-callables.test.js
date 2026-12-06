/**
 * QA 2026-12-06: App Marketplace, the Conversations "payment link" picker and Memberships > Offers called the
 * Firebase-era `payments` callable. On the VPS every callable is POST /api/v1/callables/<name> and there is no
 * `payments` route (only `paymentsHub`), so they got 404: the marketplace showed "Status unavailable" for payments,
 * the picker could not list or create a payment link, and Offers could not list payment links.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = (p) => readFileSync(join(root, p), "utf8");

function walk(dir, out = []) {
  for (const n of readdirSync(join(root, dir))) {
    const p = `${dir}/${n}`;
    if (statSync(join(root, p)).isDirectory()) walk(p, out);
    else if (/\.(jsx?|mjs)$/.test(n)) out.push(p);
  }
  return out;
}

test("the web client never calls the legacy payments / publicPayments callables", () => {
  const api = read("src/lib/billingApi.js");
  assert.doesNotMatch(api, /invoke\(\s*["']payments["']/, "billingApi must not invoke `payments`");
  assert.doesNotMatch(api, /invoke\(\s*["']publicPayments["']/, "billingApi must not invoke `publicPayments`");
  assert.doesNotMatch(api, /export const (pay|publicPay)\s*=/, "the legacy pay / publicPay helpers are gone");
  for (const f of walk("src")) {
    const s = read(f);
    const m = s.match(/import\s*\{([^}]*)\}\s*from\s*["']@\/lib\/billingApi["']/);
    if (!m) continue;
    const names = m[1].split(",").map((x) => x.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    assert.ok(!names.includes("pay") && !names.includes("publicPay"), `${f} imports a legacy payments helper`);
  }
});

test("the VPS serves paymentsHub, and the three screens use it", () => {
  assert.match(read("server/src/payments/routes.js"), /api\.post\("\/callables\/paymentsHub"/);
  assert.doesNotMatch(read("server/src/payments/routes.js"), /api\.post\("\/callables\/payments"/);
  assert.match(read("src/pages/account/AccountAppMarketplace.jsx"), /payHub\(accountId, "status"\)/);
  const picker = read("src/components/conversations/PaymentLinkPicker.jsx");
  assert.match(picker, /payHub\(accountId, "list", \{ type: "link" \}\)/);
  assert.match(picker, /payHub\(accountId, "list", \{ type: "invoice" \}\)/);
  assert.match(picker, /payHub\(accountId, "save", \{ type: "link"/);
  assert.match(read("src/components/marketing/memberships/OffersPanel.jsx"), /payHub\(accountId, "list", \{ type: "link" \}\)/);
});

test("App Marketplace reads the payments connection the VPS returns (connection.connected), not stripe_connect", () => {
  const s = read("src/pages/account/AccountAppMarketplace.jsx");
  assert.doesNotMatch(s, /stripe_connect/);
  assert.match(s, /payments\.connection\?\.connected/);
});
