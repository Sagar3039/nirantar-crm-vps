import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { countryCodeForAccount } from "../src/conversations/repo.js";

test("server copy of timezoneRegion.js equals the app's", () => {
  const a = fs.readFileSync(new URL("../src/lib/timezoneRegion.js", import.meta.url), "utf8");
  const b = fs.readFileSync(new URL("../../src/lib/timezoneRegion.js", import.meta.url), "utf8");
  assert.equal(a.replace(/\r\n/g, "\n"), b.replace(/\r\n/g, "\n"));
});

test("default calling code follows the sub-account, never a blanket +91", () => {
  assert.equal(countryCodeForAccount({ timezone: "America/New_York" }), "1");
  assert.equal(countryCodeForAccount({ timezone: "America/Chicago" }), "1");
  assert.equal(countryCodeForAccount({ timezone: "Asia/Kolkata" }), "91");
  assert.equal(countryCodeForAccount({ timezone: "Australia/Sydney" }), "61");
  assert.equal(countryCodeForAccount({ timezone: "Europe/London" }), "44");
  assert.equal(countryCodeForAccount({ phone_country_code: "+44", timezone: "America/New_York" }), "44", "an explicit setting wins");
  assert.equal(countryCodeForAccount({}), "1", "unknown -> US (most accounts), not India");
});
