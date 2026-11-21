// Run with: cd functions && node --test test/email-provider-errors.test.js
// SendGrid answers that mean the whole account can't send (credits used up, key revoked) are told apart from
// problems with one message, so they are logged as errors (alerting) and shown to people in plain words.
const test = require("node:test");
const assert = require("node:assert");
const { providerAccountUnavailable } = require("../src/email");

test("account-level SendGrid failures are recognised", () => {
  assert.equal(providerAccountUnavailable("Maximum credits exceeded", 401), true);
  assert.equal(providerAccountUnavailable("Maximum credits exceeded", null), true);
  assert.equal(providerAccountUnavailable("The provided authorization grant is invalid, expired, or revoked", 401), true);
  assert.equal(providerAccountUnavailable("access forbidden", 403), true);
  assert.equal(providerAccountUnavailable("Your account has been disabled", null), true);
});

test("per-message problems are not treated as the account being down", () => {
  assert.equal(providerAccountUnavailable("Does not contain a valid address.", 400), false);
  assert.equal(providerAccountUnavailable("The from address does not match a verified Sender Identity.", 403), true, "403 from SendGrid is account-level (sender identity / permission)");
  assert.equal(providerAccountUnavailable("Too Many Requests", 429), false);
  assert.equal(providerAccountUnavailable("", 500), false);
});
