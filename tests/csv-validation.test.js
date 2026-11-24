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

describe("CSV Helper & RFC-4180 Parsing Suite", () => {
  it("should parse standard comma-separated values correctly", () => {
    const csv = "first_name,last_name,email\nBruce,Wayne,bruce@wayne.com\nClark,Kent,clark@dailyplanet.com";
    const rows = parseRFC4180Csv(csv);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], ["first_name", "last_name", "email"]);
    assert.deepEqual(rows[1], ["Bruce", "Wayne", "bruce@wayne.com"]);
    assert.deepEqual(rows[2], ["Clark", "Kent", "clark@dailyplanet.com"]);
  });

  it("should correctly handle quotes containing embedded commas", () => {
    const csv = 'first_name,company,address\nBruce,"Wayne Enterprises, Inc.","1007 Mountain Drive, Gotham City"';
    const rows = parseRFC4180Csv(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[1][1], "Wayne Enterprises, Inc.");
    assert.equal(rows[1][2], "1007 Mountain Drive, Gotham City");
  });

  it("should correctly handle escaped double quotes (\"\")", () => {
    const csv = 'first_name,company\nTony,"Stark ""Iron Man"" Industries"';
    const rows = parseRFC4180Csv(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[1][1], 'Stark "Iron Man" Industries');
  });

  it("should strip UTF-8 Byte Order Mark (BOM)", () => {
    const csv = '\uFEFFfirst_name,last_name\nDiana,Prince';
    const rows = parseRFC4180Csv(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0][0], "first_name");
    assert.equal(rows[1][0], "Diana");
  });

  it("should normalize header aliases accurately", () => {
    assert.equal(normalizeHeaderKey("First Name"), "first_name");
    assert.equal(normalizeHeaderKey("Given Name"), "first_name");
    assert.equal(normalizeHeaderKey("Last Name"), "last_name");
    assert.equal(normalizeHeaderKey("Email Address"), "email");
    assert.equal(normalizeHeaderKey("Mobile Phone"), "phone");
    assert.equal(normalizeHeaderKey("Business Name"), "company");
    assert.equal(normalizeHeaderKey("Contact Type"), "status");
    assert.equal(normalizeHeaderKey("Labels"), "tags");
    assert.equal(normalizeHeaderKey("Zip Code"), "postal_code");
  });

  it("should parse full contacts CSV with aliases and tag arrays", () => {
    const csv = `First Name,Last Name,Email Address,Mobile,Business Name,Lead Status,Labels,Custom Industry\nBarry,Allen,barry@ccpd.gov,+15551234567,Central City Police,Lead,"Justice League, Speedster, VIP",Forensics`;
    const contacts = parseContactsCsv(csv, "sub-acc-1");
    assert.equal(contacts.length, 1);
    const c = contacts[0];
    assert.equal(c.first_name, "Barry");
    assert.equal(c.last_name, "Allen");
    assert.equal(c.email, "barry@ccpd.gov");
    assert.equal(c.phone, "+15551234567");
    assert.equal(c.company, "Central City Police");
    assert.equal(c.status, "lead");
    assert.equal(c.sub_account_id, "sub-acc-1");
    assert.deepEqual(c.tags, ["Justice League", "Speedster", "VIP"]);
    assert.equal(c.custom_fields?.["Custom Industry"], "Forensics");
  });

  it("should fallback to splitting full name when first name column is absent", () => {
    const csv = `Full Name,Email\nPeter Benjamin Parker,peter@dailybugle.com`;
    const contacts = parseContactsCsv(csv);
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].first_name, "Peter");
    assert.equal(contacts[0].last_name, "Benjamin Parker");
  });

  it("should export contacts to RFC-4180 formatted CSV", () => {
    const contacts = [
      {
        first_name: "Bruce",
        last_name: "Wayne",
        email: "bruce@wayne.com",
        phone: "+15559876543",
        company: "Wayne Enterprises, Inc.",
        job_title: "CEO",
        status: "customer",
        source: "referral",
        tags: ["VIP", "High Net Worth"],
        address: "1007 Mountain Dr",
        city: "Gotham",
        state: "NJ",
        postal_code: "07001",
        country: "United States",
        website: "https://wayne.com",
        created_date: "2026-08-18"
      }
    ];

    const exported = exportContactsToCsv(contacts);
    assert.ok(exported.includes('"First Name"'));
    assert.ok(exported.includes('"Bruce"'));
    assert.ok(exported.includes('"Wayne Enterprises, Inc."'));
    assert.ok(exported.includes('"VIP, High Net Worth"'));
  });
});

describe("Contact Validation & Tag Builder Suite", () => {
  it("should validate required non-empty first_name", () => {
    const res1 = validateContactForm({ first_name: "   " });
    assert.equal(res1.isValid, false);
    assert.ok(res1.errors.first_name);

    const res2 = validateContactForm({ first_name: "Bruce" });
    assert.equal(res2.isValid, true);
  });

  it("should validate email format strictly", () => {
    const res1 = validateContactForm({ first_name: "Bruce", email: "invalid-email" });
    assert.equal(res1.isValid, false);
    assert.ok(res1.errors.email);

    const res2 = validateContactForm({ first_name: "Bruce", email: "bruce@wayne.com" });
    assert.equal(res2.isValid, true);
  });

  it("should validate phone format strictly", () => {
    const res1 = validateContactForm({ first_name: "Bruce", phone: "123" });
    assert.equal(res1.isValid, false);
    assert.ok(res1.errors.phone);

    const res2 = validateContactForm({ first_name: "Bruce", phone: "+1 (555) 234-5678" });
    assert.equal(res2.isValid, true);
  });

  it("should validate additional emails and additional phones", () => {
    const invalidRes = validateContactForm({
      first_name: "Bruce",
      email: "bruce@wayne.com",
      additional_emails: ["not-an-email"],
      additional_phones: ["123"]
    });
    assert.equal(invalidRes.isValid, false);
    assert.ok(invalidRes.errors.additional_email_0);
    assert.ok(invalidRes.errors.additional_phone_0);

    const validRes = validateContactForm({
      first_name: "Bruce",
      email: "bruce@wayne.com",
      additional_emails: ["batman@wayne.com", ""],
      additional_phones: ["+15551234567"]
    });
    assert.equal(validRes.isValid, true);
  });

  it("should deduplicate tags case-insensitively", () => {
    const initial = ["VIP", "Lead"];
    const updated = addTagsCaseInsensitive("vip, Hot, lead, Prospect", initial);
    assert.deepEqual(updated, ["VIP", "Lead", "Hot", "Prospect"]);
  });
});
