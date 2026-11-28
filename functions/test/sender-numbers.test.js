const test = require("node:test");
const assert = require("node:assert");
const { ownNumbers, isOwnNumber, defaultSender, isPickedNumber } = require("../src/lib/senderNumbers");

// One Twilio account shared by sub-accounts: 3 numbers on it, 2 assigned to this sub-account.
const cred = {
  phone_numbers: [{ phone_number: "+15550001111" }, { phone_number: "+15550002222" }, { phone_number: "+15550003333" }],
  assigned_numbers: ["+15550002222", "+15550001111"],
  default_number: "+15550001111",
};

test("a sub-account's own numbers are its assigned ones, default first - never the shared account's whole list", () => {
  assert.deepStrictEqual(ownNumbers(cred), ["+15550001111", "+15550002222"]);
  assert.strictEqual(defaultSender(cred), "+15550001111");
  assert.ok(isOwnNumber(cred, "+1 (555) 000-2222"), "digits compared");
  assert.ok(isOwnNumber(cred, "whatsapp:+15550001111"));
  assert.ok(!isOwnNumber(cred, "+15550003333"), "on the Twilio account but not assigned");
  assert.ok(!isOwnNumber(cred, ""));
  assert.ok(!isOwnNumber(null, "+15550001111"));
});

test("no default: the first assigned number; nothing assigned: none", () => {
  assert.strictEqual(defaultSender({ assigned_numbers: ["+15550002222"] }), "+15550002222");
  assert.strictEqual(defaultSender({ phone_numbers: cred.phone_numbers }), null);
  assert.deepStrictEqual(ownNumbers(undefined), []);
});

test("a dialer identity or an empty value is not a picked number", () => {
  assert.ok(isPickedNumber("+15550001111"));
  assert.ok(!isPickedNumber("client:uid1"));
  assert.ok(!isPickedNumber(""));
  assert.ok(!isPickedNumber(undefined));
});
