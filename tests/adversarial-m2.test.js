import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseRFC4180Csv,
  normalizeHeaderKey,
  parseContactsCsv,
  exportContactsToCsv,
  escapeCsvField,
  parseTagsArray,
  normalizeContactStatus
} from "../src/utils/csvHelper.js";
import {
  validateContactForm,
  addTagsCaseInsensitive
} from "../src/utils/validation.js";

describe("Adversarial Stress Test: Milestone 2 Contact Management", () => {
  it("A1: Complex multiline RFC-4180 CSV parsing with escaped quotes and embedded commas", () => {
    const complexCsv =
      '\uFEFF"First Name","Last Name","Company Name","Email Address","Mobile Phone","Tags"\n' +
      '"Bruce","Wayne","Wayne ""Enterprises"", Inc.","bruce@wayne.com","+1 (555) 999-8888","VIP, Executive, Gotham"\n' +
      '"Clark\n""Superman""","Kent","Daily Planet","clark@dailyplanet.com","+1 (555) 111-2222","Metropolis; Krypton | Reporter"\n';

    const rows = parseRFC4180Csv(complexCsv);
    assert.equal(rows.length, 3);
    assert.equal(rows[0][0], "First Name");
    assert.equal(rows[1][2], 'Wayne "Enterprises", Inc.');
    assert.equal(rows[2][0], 'Clark\n"Superman"');

    const contacts = parseContactsCsv(complexCsv, "loc-123");
    assert.equal(contacts.length, 2);
    assert.equal(contacts[0].first_name, "Bruce");
    assert.equal(contacts[0].company, 'Wayne "Enterprises", Inc.');
    assert.deepEqual(contacts[0].tags, ["VIP", "Executive", "Gotham"]);
    assert.equal(contacts[1].first_name, 'Clark\n"Superman"');
    assert.deepEqual(contacts[1].tags, ["Metropolis", "Krypton", "Reporter"]);
  });

  it("A2: CSV Export -> Re-import Round-Trip Data Integrity", () => {
    const originalContacts = [
      {
        first_name: "Bruce",
        last_name: "Wayne",
        email: "bruce@wayne.com",
        phone: "+1-555-BAT-MAN",
        company: 'Wayne "Tech" & Holdings, LLC',
        job_title: "Chairman",
        status: "customer",
        source: "referral",
        tags: ["High Net Worth", "VIP", "Gotham"],
        address: "1007 Mountain Drive",
        city: "Gotham City",
        state: "NJ",
        postal_code: "07001",
        country: "United States",
        website: "https://wayne-enterprises.com",
        created_date: "2026-08-18"
      },
      {
        first_name: "Diana",
        last_name: "Prince",
        email: "diana@themyscira.gov",
        phone: "+1-555-987-6543",
        company: "Antiquities Museum",
        job_title: "Curator",
        status: "prospect",
        source: "website",
        tags: ["Amazon", "Diplomat"],
        address: "Gateway City Blvd",
        city: "Gateway City",
        state: "CA",
        postal_code: "90210",
        country: "United States",
        website: "https://themyscira.gov",
        created_date: "2026-08-18"
      }
    ];

    const exported = exportContactsToCsv(originalContacts);
    const reimported = parseContactsCsv(exported);

    assert.equal(reimported.length, 2);
    assert.equal(reimported[0].first_name, originalContacts[0].first_name);
    assert.equal(reimported[0].last_name, originalContacts[0].last_name);
    assert.equal(reimported[0].email, originalContacts[0].email);
    assert.equal(reimported[0].company, originalContacts[0].company);
    assert.equal(reimported[0].status, originalContacts[0].status);
    assert.deepEqual(reimported[0].tags, originalContacts[0].tags);

    assert.equal(reimported[1].first_name, originalContacts[1].first_name);
    assert.equal(reimported[1].company, originalContacts[1].company);
    assert.deepEqual(reimported[1].tags, originalContacts[1].tags);
  });

  it("A3: Form Validation Edge Cases (whitespace, invalid emails, short phones)", () => {
    // 1. Whitespace only first_name should fail
    const v1 = validateContactForm({ first_name: "   \t\n  " });
    assert.equal(v1.isValid, false);
    assert.equal(v1.errors.first_name, "First name is required");

    // 2. Invalid emails should fail
    const invalidEmails = ["bruce@", "@wayne.com", "bruce@wayne", "bruce wayne@gmail.com", "bruce@@gmail.com"];
    for (const em of invalidEmails) {
      const v = validateContactForm({ first_name: "Bruce", email: em });
      assert.equal(v.isValid, false, `Expected ${em} to be rejected`);
      assert.ok(v.errors.email);
    }

    // 3. Valid emails should pass
    const validEmails = ["bruce.wayne@wayne-tech.co.uk", "clark+super@dailyplanet.com", "info_123@sub.domain.org"];
    for (const em of validEmails) {
      const v = validateContactForm({ first_name: "Bruce", email: em });
      assert.equal(v.isValid, true, `Expected ${em} to be accepted`);
    }

    // 4. Phone numbers under 7 digits or with invalid characters should fail
    const invalidPhones = ["12345", "123-abc-7890", "(123) 45#6789"];
    for (const ph of invalidPhones) {
      const v = validateContactForm({ first_name: "Bruce", phone: ph });
      assert.equal(v.isValid, false, `Expected ${ph} to be rejected`);
      assert.ok(v.errors.phone);
    }

    // 5. Valid phone formats should pass
    const validPhones = ["+1 (555) 234-5678", "555-234-5678", "+44 20 7946 0919", "5552345678"];
    for (const ph of validPhones) {
      const v = validateContactForm({ first_name: "Bruce", phone: ph });
      assert.equal(v.isValid, true, `Expected ${ph} to be accepted`);
    }
  });

  it("A4: Tag Tokenizer & Case-Insensitive Deduplication Stress Testing", () => {
    const initial = ["Enterprise", "Tier-1", "VIP"];
    const input = "vip, TIER-1, enterprise, New Tag, ,   , new tag, Tier-2; Tier-3";
    const result = addTagsCaseInsensitive(input, initial);

    // Should preserve initial 3 and add only unique new ones: New Tag, Tier-2, Tier-3
    assert.deepEqual(result, ["Enterprise", "Tier-1", "VIP", "New Tag", "Tier-2", "Tier-3"]);
  });

  it("A5: Status Normalization across varied input representations", () => {
    assert.equal(normalizeContactStatus("Lead"), "lead");
    assert.equal(normalizeContactStatus("New Lead"), "lead");
    assert.equal(normalizeContactStatus("Prospect / Qualified"), "prospect");
    assert.equal(normalizeContactStatus("Customer / Client Won"), "customer");
    assert.equal(normalizeContactStatus("Lost / Churned"), "churned");
    assert.equal(normalizeContactStatus("Disqualified / Unqualified"), "unqualified");
    assert.equal(normalizeContactStatus(""), "lead");
    assert.equal(normalizeContactStatus(null), "lead");
  });
});
