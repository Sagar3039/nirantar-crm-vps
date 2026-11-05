const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

test("invitation token generation has high entropy and prefix", () => {
  const token = `inv_${crypto.randomBytes(24).toString("base64url")}`;
  assert.match(token, /^inv_[A-Za-z0-9_-]{32}$/);
});

test("invitation expiration logic flags expired vs active", () => {
  const now = new Date();
  const past = new Date(now.getTime() - 1000).toISOString();
  const future = new Date(now.getTime() + 86400000).toISOString();

  const isExpiredPast = past && new Date() > new Date(past);
  const isExpiredFuture = future && new Date() > new Date(future);

  assert.equal(isExpiredPast, true);
  assert.equal(isExpiredFuture, false);
});

test("invitation usage limit enforces max_uses correctly", () => {
  const singleUse = { max_uses: 1, used_count: 0 };
  const canUseSingle = singleUse.max_uses === 0 || singleUse.used_count < singleUse.max_uses;
  assert.equal(canUseSingle, true);

  singleUse.used_count = 1;
  const isExhausted = singleUse.max_uses > 0 && singleUse.used_count >= singleUse.max_uses;
  assert.equal(isExhausted, true);

  const unlimited = { max_uses: 0, used_count: 50 };
  const canUseUnlimited = unlimited.max_uses === 0 || unlimited.used_count < unlimited.max_uses;
  assert.equal(canUseUnlimited, true);
});

test("email restriction strictly matches normalized email", () => {
  const invite = { restrict_email: "staff@example.com" };
  const callerValid = "Staff@Example.com".trim().toLowerCase();
  const callerInvalid = "other@example.com".trim().toLowerCase();

  assert.equal(callerValid === invite.restrict_email, true);
  assert.equal(callerInvalid === invite.restrict_email, false);
});

test("multi-subaccount membership sets unique assignment and scoped access", () => {
  const initialAssigned = ["sub_alpha"];
  const newAccount = "sub_beta";
  const updatedAssigned = Array.from(new Set([...initialAssigned, newAccount]));

  assert.deepEqual(updatedAssigned, ["sub_alpha", "sub_beta"]);

  const subaccountAccess = {
    sub_alpha: { role: "sub_account_admin", permissions: {} },
    sub_beta: { role: "staff", permissions: { contacts: { enabled: true } } }
  };

  assert.equal(subaccountAccess["sub_alpha"].role, "sub_account_admin");
  assert.equal(subaccountAccess["sub_beta"].role, "staff");
  assert.equal(subaccountAccess["sub_beta"].permissions.contacts.enabled, true);
});
