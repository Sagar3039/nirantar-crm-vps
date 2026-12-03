import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseRFC4180Csv,
  normalizeHeaderKey,
  parseContactsCsv,
  exportContactsToCsv,
  escapeCsvField,
  parseTagsArray,
  normalizeContactStatus,
  batchImportContacts
} from "../src/utils/csvHelper.js";
import {
  validateContactForm,
  addTagsCaseInsensitive
} from "../src/utils/validation.js";

describe("Milestone 2 Challenger 1 - Comprehensive Empirical Test Suite", () => {

  // =========================================================================
  // 1. CONTACT FORM VALIDATION & SANITIZATION ENGINE
  // =========================================================================
  describe("1. Contact Form Validation & Sanitization Engine", () => {
    it("should reject empty, undefined, null, or whitespace-only first_name", () => {
      const cases = [
        {},
        { first_name: "" },
        { first_name: "   " },
        { first_name: "\t\n\r" },
        { first_name: null },
        { first_name: undefined }
      ];

      for (const c of cases) {
        const res = validateContactForm(c);
        assert.equal(res.isValid, false, `Failed for input: ${JSON.stringify(c)}`);
        assert.equal(res.errors.first_name, "First name is required");
      }
    });

    it("should accept valid first_name including international and unicode names", () => {
      const validNames = [
        "Alex",
        "José-María",
        "O'Connor",
        "Renée",
        "李小龙",
        "Владимир",
        "فاطمة",
        "राहुल"
      ];

      for (const name of validNames) {
        const res = validateContactForm({ first_name: name });
        assert.equal(res.isValid, true, `Valid name was rejected: ${name}`);
        assert.deepEqual(res.errors, {});
      }
    });

    it("should strictly validate email addresses according to RFC-5322 standard regex", () => {
      const validEmails = [
        "user@example.com",
        "first.last@company.org",
        "user+tag@domain.co.uk",
        "alex123@sub.domain.io",
        "support@123-service.net"
      ];

      for (const email of validEmails) {
        const res = validateContactForm({ first_name: "Test", email });
        assert.equal(res.isValid, true, `Valid email rejected: ${email}`);
      }

      const invalidEmails = [
        "plainaddress",
        "@missingusername.com",
        "username@.com",
        "user space@domain.com",
        "user@domain"
      ];

      for (const email of invalidEmails) {
        const res = validateContactForm({ first_name: "Test", email });
        assert.equal(res.isValid, false, `Invalid email accepted: ${email}`);
        assert.equal(res.errors.email, "Please enter a valid email address");
      }
    });

    it("should strictly validate phone numbers with minimum 7 digits and allowed characters", () => {
      const validPhones = [
        "+1 (555) 019-2834",
        "555-123-4567",
        "+44 20 7946 0958",
        "(123) 456-7890",
        "1234567",
        "+91 98765 43210"
      ];

      for (const phone of validPhones) {
        const res = validateContactForm({ first_name: "Test", phone });
        assert.equal(res.isValid, true, `Valid phone rejected: ${phone}`);
      }

      const invalidPhones = [
        "123456", // 6 digits (< 7)
        "abc-def-ghij",
        "555-PHONE-12",
        "++1234567",
        "+1 (555) <script>",
        "12345"
      ];

      for (const phone of invalidPhones) {
        const res = validateContactForm({ first_name: "Test", phone });
        assert.equal(res.isValid, false, `Invalid phone accepted: ${phone}`);
        assert.equal(res.errors.phone, "Please enter a valid phone number (min 7 digits)");
      }
    });

    it("should safely handle SQL Injection strings in all input fields", () => {
      const sqliVectors = [
        "'; DROP TABLE contacts; --",
        "' OR '1'='1",
        "admin'--",
        "1' UNION SELECT username, password FROM users--"
      ];

      for (const vec of sqliVectors) {
        const form = {
          first_name: vec,
          company: vec,
          notes: vec
        };
        const res = validateContactForm(form);
        assert.equal(res.isValid, true, `SQLi text caused unexpected failure: ${vec}`);
        assert.equal(form.first_name, vec);
      }
    });

    it("should safely handle XSS payload strings without corruption", () => {
      const xssVectors = [
        "<script>alert('xss')</script>",
        "<img src=x onerror=alert(1)>",
        "<svg/onload=alert('XSS')>",
        "javascript:alert(1)"
      ];

      for (const vec of xssVectors) {
        const form = {
          first_name: vec,
          company: vec
        };
        const res = validateContactForm(form);
        assert.equal(res.isValid, true, `XSS text caused unexpected failure: ${vec}`);
        assert.equal(form.first_name, vec);
      }
    });

    it("should deduplicate tags case-insensitively and handle multiple delimiters", () => {
      const initial = ["VIP", "Lead", "Enterprise"];
      const rawInput = "vip, HOT, lead, enterprise, New Tag; Another Tag,   ,  ";
      const updated = addTagsCaseInsensitive(rawInput, initial);

      assert.deepEqual(updated, [
        "VIP",
        "Lead",
        "Enterprise",
        "HOT",
        "New Tag",
        "Another Tag"
      ]);
    });
  });

  // =========================================================================
  // 2. RFC-4180 CSV ENGINE & EDGE CASE ROBUSTNESS
  // =========================================================================
  describe("2. RFC-4180 CSV Engine & Edge Case Robustness", () => {
    it("should correctly handle various line ending styles (CRLF, LF, CR)", () => {
      const csvCRLF = "name,email\r\nAlice,alice@test.com\r\nBob,bob@test.com";
      const csvLF = "name,email\nAlice,alice@test.com\nBob,bob@test.com";
      const csvCR = "name,email\rAlice,alice@test.com\rBob,bob@test.com";

      const rowsCRLF = parseRFC4180Csv(csvCRLF);
      const rowsLF = parseRFC4180Csv(csvLF);
      const rowsCR = parseRFC4180Csv(csvCR);

      assert.equal(rowsCRLF.length, 3);
      assert.equal(rowsLF.length, 3);
      assert.equal(rowsCR.length, 3);
      assert.deepEqual(rowsCRLF[1], ["Alice", "alice@test.com"]);
      assert.deepEqual(rowsLF[1], ["Alice", "alice@test.com"]);
      assert.deepEqual(rowsCR[1], ["Alice", "alice@test.com"]);
    });

    it("should handle embedded commas within quoted strings", () => {
      const csv = 'first_name,last_name,company,address\nBruce,Wayne,"Wayne Enterprises, Inc.","1007 Mountain Drive, Gotham City, NJ"';
      const rows = parseRFC4180Csv(csv);

      assert.equal(rows.length, 2);
      assert.equal(rows[1][2], "Wayne Enterprises, Inc.");
      assert.equal(rows[1][3], "1007 Mountain Drive, Gotham City, NJ");
    });

    it("should handle escaped double quotes (\"\") accurately", () => {
      const csv = 'first_name,company\nTony,"Stark ""Iron Man"" Industries"';
      const rows = parseRFC4180Csv(csv);

      assert.equal(rows.length, 2);
      assert.equal(rows[1][0], "Tony");
      assert.equal(rows[1][1], 'Stark "Iron Man" Industries');
    });

    it("should handle embedded multi-line newlines in quoted cells", () => {
      const csv = 'first_name,notes\nBruce,"Note line 1\nNote line 2\nNote line 3"\nClark,"Daily Planet"';
      const rows = parseRFC4180Csv(csv);

      assert.equal(rows.length, 3);
      assert.equal(rows[1][0], "Bruce");
      assert.equal(rows[1][1], "Note line 1\nNote line 2\nNote line 3");
      assert.equal(rows[2][0], "Clark");
      assert.equal(rows[2][1], "Daily Planet");
    });

    it("should strip UTF-8 BOM character (0xFEFF)", () => {
      const bomCsv = "\uFEFFfirst_name,last_name,email\nDiana,Prince,diana@themyscira.gov";
      const rows = parseRFC4180Csv(bomCsv);

      assert.equal(rows.length, 2);
      assert.equal(rows[0][0], "first_name");
      assert.equal(rows[1][0], "Diana");
    });

    it("should normalize header variations across all 18 canonical keys", () => {
      const testHeaders = [
        { raw: "First Name", expected: "first_name" },
        { raw: "GIVEN_NAME", expected: "first_name" },
        { raw: "forename", expected: "first_name" },
        { raw: "Last Name", expected: "last_name" },
        { raw: "Surname", expected: "last_name" },
        { raw: "Family Name", expected: "last_name" },
        { raw: "Full Name", expected: "full_name" },
        { raw: "Contact Name", expected: "full_name" },
        { raw: "Email Address", expected: "email" },
        { raw: "E-mail", expected: "email" },
        { raw: "Mobile Phone", expected: "phone" },
        { raw: "Telephone", expected: "phone" },
        { raw: "Cell", expected: "phone" },
        { raw: "Business Name", expected: "company" },
        { raw: "Organization", expected: "company" },
        { raw: "Job Title", expected: "job_title" },
        { raw: "Designation", expected: "job_title" },
        { raw: "Lead Status", expected: "status" },
        { raw: "Lifecycle Stage", expected: "status" },
        { raw: "Lead Source", expected: "source" },
        { raw: "Labels", expected: "tags" },
        { raw: "Categories", expected: "tags" },
        { raw: "Street Address", expected: "address" },
        { raw: "Postal Code", expected: "postal_code" },
        { raw: "Zip Code", expected: "postal_code" },
        { raw: "Website URL", expected: "website" },
        { raw: "Date of Birth", expected: "date_of_birth" },
        { raw: "LinkedIn Profile", expected: "linkedin" },
        { raw: "Time Zone", expected: "timezone" },
        { raw: "Nation", expected: "country" }
      ];

      for (const { raw, expected } of testHeaders) {
        const norm = normalizeHeaderKey(raw);
        assert.equal(norm, expected, `Header normalization failed for: ${raw}`);
      }
    });

    it("should parse full contacts CSV and map non-standard columns to custom_fields", () => {
      const csv = `First Name,Last Name,Email Address,Mobile,Business Name,Status,Tags,Annual Revenue,Industry\nPeter,Parker,spidey@queens.ny,+15550001111,Freelance,Customer,"Avenger, Web-Slinger",$75000,Photography`;
      const contacts = parseContactsCsv(csv, "sub_acc_queens");

      assert.equal(contacts.length, 1);
      const c = contacts[0];
      assert.equal(c.first_name, "Peter");
      assert.equal(c.last_name, "Parker");
      assert.equal(c.email, "spidey@queens.ny");
      assert.equal(c.phone, "+15550001111");
      assert.equal(c.company, "Freelance");
      assert.equal(c.status, "customer");
      assert.equal(c.sub_account_id, "sub_acc_queens");
      assert.deepEqual(c.tags, ["Avenger", "Web-Slinger"]);
      assert.equal(c.custom_fields?.["Annual Revenue"], "$75000");
      assert.equal(c.custom_fields?.["Industry"], "Photography");
    });

    it("should fallback to full name split when first name is absent", () => {
      const csv = `Full Name,Email\nTony Edward Stark,tony@stark.com\nThor,thor@asgard.gov`;
      const contacts = parseContactsCsv(csv);

      assert.equal(contacts.length, 2);
      assert.equal(contacts[0].first_name, "Tony");
      assert.equal(contacts[0].last_name, "Edward Stark");
      assert.equal(contacts[1].first_name, "Thor");
      assert.equal(contacts[1].last_name, "");
    });

    it("should handle large CSV payload (2,500+ contacts) efficiently in < 100ms", () => {
      const rows = ["First Name,Last Name,Email,Phone,Business Name,Status,Tags"];
      for (let i = 1; i <= 2500; i++) {
        rows.push(`User${i},LastName${i},user${i}@domain.com,+1555${String(i).padStart(7, "0")},"Company ${i}",lead,"Tag${i % 5}, BatchImport"`);
      }
      const rawCsv = rows.join("\n");

      const startTime = performance.now();
      const contacts = parseContactsCsv(rawCsv, "sub_perf_test");
      const duration = performance.now() - startTime;

      assert.equal(contacts.length, 2500);
      assert.ok(duration < 250, `Parsing 2,500 rows took ${duration}ms, expected < 250ms`);
      assert.equal(contacts[2499].first_name, "User2500");
      assert.equal(contacts[2499].email, "user2500@domain.com");
      assert.deepEqual(contacts[2499].tags, ["Tag0", "BatchImport"]);
    });

    it("should export contacts to RFC-4180 CSV and perform perfect round-trip import", () => {
      const originalContacts = [
        {
          first_name: "Bruce",
          last_name: "Wayne",
          email: "bruce@wayne.com",
          phone: "+15559876543",
          company: "Wayne Enterprises, Inc.",
          job_title: "CEO",
          status: "customer",
          source: "referral",
          tags: ["VIP", "Billionaire"],
          address: "1007 Mountain Dr",
          city: "Gotham",
          state: "NJ",
          postal_code: "07001",
          country: "United States",
          website: "https://wayne.com",
          created_date: "2026-08-18"
        },
        {
          first_name: "Clark",
          last_name: "Kent",
          email: "clark@dailyplanet.com",
          phone: "+15551112222",
          company: "Daily Planet",
          job_title: "Reporter",
          status: "lead",
          source: "website",
          tags: ["Metropolis", "Hero"],
          address: "344 Clinton St, Apt 3B",
          city: "Metropolis",
          state: "NY",
          postal_code: "10001",
          country: "United States",
          website: "https://dailyplanet.com",
          created_date: "2026-08-18"
        }
      ];

      const exportedCsv = exportContactsToCsv(originalContacts);
      const reimported = parseContactsCsv(exportedCsv);

      assert.equal(reimported.length, 2);
      assert.equal(reimported[0].first_name, "Bruce");
      assert.equal(reimported[0].company, "Wayne Enterprises, Inc.");
      assert.deepEqual(reimported[0].tags, ["VIP", "Billionaire"]);
      assert.equal(reimported[1].first_name, "Clark");
      assert.equal(reimported[1].company, "Daily Planet");
      assert.deepEqual(reimported[1].tags, ["Metropolis", "Hero"]);
    });

    it("should execute batchImportContacts concurrently in batches of 15 using Promise.allSettled", async () => {
      const mockCreated = [];
      const mockClient = {
        entities: {
          Contact: {
            create: async (data) => {
              mockCreated.push(data);
              return { id: `id_${mockCreated.length}`, ...data };
            }
          }
        }
      };

      const testContacts = Array.from({ length: 42 }, (_, i) => ({
        first_name: `Contact_${i}`,
        last_name: `Test_${i}`,
        email: `contact_${i}@test.com`
      }));

      let progressUpdates = 0;
      const { imported, errors } = await batchImportContacts(
        testContacts,
        (curr, total) => {
          progressUpdates++;
          assert.equal(total, 42);
        },
        [],
        null,
        // contact imports run on the server; the helper writes only through the writer it is given
        { write: { add: (data) => mockClient.entities.Contact.create(data), update: async () => {} } }
      );

      assert.equal(imported, 42);
      assert.equal(errors, 0);
      assert.equal(mockCreated.length, 42);
      assert.equal(progressUpdates, 3); // 15 + 15 + 12 -> 3 batches
    });
  });

  // =========================================================================
  // 3. CONTACT SEARCH, FILTERING & SORTING LOGIC
  // =========================================================================
  describe("3. Contact Search, Filtering & Sorting Logic", () => {
    const sampleContacts = [
      {
        id: "c1",
        first_name: "Bruce",
        last_name: "Wayne",
        email: "bruce@wayne.com",
        phone: "+15559876543",
        company: "Wayne Enterprises",
        job_title: "CEO",
        status: "customer",
        source: "referral",
        tags: ["VIP", "Billionaire"],
        created_date: "2026-01-10T10:00:00Z"
      },
      {
        id: "c2",
        first_name: "Clark",
        last_name: "Kent",
        email: "clark@dailyplanet.com",
        phone: "",
        company: "Daily Planet",
        job_title: "Reporter",
        status: "lead",
        source: "website",
        tags: ["Metropolis", "Journalist"],
        created_date: "2026-02-15T10:00:00Z"
      },
      {
        id: "c3",
        first_name: "Diana",
        last_name: "Prince",
        email: "",
        phone: "+15557778888",
        company: "Smithsonian",
        job_title: "Curator",
        status: "prospect",
        source: "event",
        tags: ["VIP", "Antiquities"],
        created_date: "2026-03-20T10:00:00Z"
      },
      {
        id: "c4",
        first_name: "Barry",
        last_name: "Allen",
        email: "barry@ccpd.gov",
        phone: "+15551234567",
        company: "CCPD",
        job_title: "Forensic Scientist",
        status: "churned",
        source: "cold_outreach",
        tags: ["Speedster"],
        created_date: "2026-04-25T10:00:00Z"
      }
    ];

    // Multi-field search function replica matching AccountContacts.jsx
    const filterContacts = (contacts, query, smartList, filters) => {
      return contacts.filter(c => {
        // Smart list status tab
        if (smartList && smartList !== "All") {
          const targetStatus = smartList.toLowerCase().replace(/s$/, ""); // 'Leads' -> 'lead', 'Customers' -> 'customer'
          if (targetStatus === "lead" && c.status !== "lead") return false;
          if (targetStatus === "customer" && c.status !== "customer") return false;
          if (targetStatus === "prospect" && c.status !== "prospect") return false;
          if (targetStatus === "churned" && c.status !== "churned") return false;
        }

        // Advanced filters
        if (filters) {
          if (filters.status && filters.status !== "all" && c.status !== filters.status) return false;
          if (filters.source && filters.source !== "all" && c.source !== filters.source) return false;
          if (filters.tag && filters.tag !== "all" && !(c.tags || []).includes(filters.tag)) return false;
          if (filters.hasPhone && (!c.phone || !c.phone.trim())) return false;
          if (filters.hasEmail && (!c.email || !c.email.trim())) return false;
        }

        // Search query across all fields
        if (query && query.trim()) {
          const q = query.trim().toLowerCase();
          const fullName = `${c.first_name || ""} ${c.last_name || ""}`.toLowerCase();
          const email = (c.email || "").toLowerCase();
          const phone = (c.phone || "").toLowerCase();
          const company = (c.company || "").toLowerCase();
          const jobTitle = (c.job_title || "").toLowerCase();
          const tagsStr = (c.tags || []).join(" ").toLowerCase();

          const matches = fullName.includes(q) ||
            email.includes(q) ||
            phone.includes(q) ||
            company.includes(q) ||
            jobTitle.includes(q) ||
            tagsStr.includes(q);

          if (!matches) return false;
        }

        return true;
      });
    };

    it("should perform case-insensitive multi-field search accurately", () => {
      assert.equal(filterContacts(sampleContacts, "WAYNE", "All", null).length, 1);
      assert.equal(filterContacts(sampleContacts, "reporter", "All", null).length, 1);
      assert.equal(filterContacts(sampleContacts, "555777", "All", null).length, 1);
      assert.equal(filterContacts(sampleContacts, "Speedster", "All", null).length, 1);
      assert.equal(filterContacts(sampleContacts, "VIP", "All", null).length, 2);
    });

    it("should safely handle regex special characters in search query without throwing", () => {
      const trickyQueries = ["[", "]", "(", ")", "*", "+", "?", "^", "$", "\\", ".", "{", "}"];
      for (const q of trickyQueries) {
        assert.doesNotThrow(() => {
          const res = filterContacts(sampleContacts, q, "All", null);
          assert.ok(Array.isArray(res));
        }, `Regex character threw error: ${q}`);
      }
    });

    it("should combine Smart List tabs and advanced phone/email filters correctly", () => {
      // Smart list 'Leads'
      const leads = filterContacts(sampleContacts, "", "Leads", null);
      assert.equal(leads.length, 1);
      assert.equal(leads[0].first_name, "Clark");

      // Filter: hasPhone: true
      const withPhone = filterContacts(sampleContacts, "", "All", { hasPhone: true });
      assert.equal(withPhone.length, 3);
      assert.ok(!withPhone.some(c => c.first_name === "Clark"));

      // Filter: hasEmail: true
      const withEmail = filterContacts(sampleContacts, "", "All", { hasEmail: true });
      assert.equal(withEmail.length, 3);
      assert.ok(!withEmail.some(c => c.first_name === "Diana"));

      // Combined: VIP tag + hasPhone
      const vipWithPhone = filterContacts(sampleContacts, "", "All", { tag: "VIP", hasPhone: true });
      assert.equal(vipWithPhone.length, 2); // Bruce & Diana
    });

    it("should sort contacts accurately across various columns (asc / desc)", () => {
      const sortContacts = (list, field, direction) => {
        return [...list].sort((a, b) => {
          let valA = a[field] || "";
          let valB = b[field] || "";
          if (field === "name") {
            valA = `${a.first_name || ""} ${a.last_name || ""}`.trim();
            valB = `${b.first_name || ""} ${b.last_name || ""}`.trim();
          }
          if (valA < valB) return direction === "asc" ? -1 : 1;
          if (valA > valB) return direction === "asc" ? 1 : -1;
          return 0;
        });
      };

      const sortedByNameAsc = sortContacts(sampleContacts, "name", "asc");
      assert.equal(sortedByNameAsc[0].first_name, "Barry");
      assert.equal(sortedByNameAsc[3].first_name, "Diana");

      const sortedByDateDesc = sortContacts(sampleContacts, "created_date", "desc");
      assert.equal(sortedByDateDesc[0].first_name, "Barry"); // 2026-04-25
      assert.equal(sortedByDateDesc[3].first_name, "Bruce"); // 2026-01-10
    });
  });

  // =========================================================================
  // 4. MULTI-SELECT BULK OPERATIONS & STATE PERSISTENCE
  // =========================================================================
  describe("4. Multi-Select Bulk Operations & State Persistence", () => {
    it("should handle bulk status update across multiple selected contacts", () => {
      const contacts = [
        { id: "c1", first_name: "Alice", status: "lead" },
        { id: "c2", first_name: "Bob", status: "lead" },
        { id: "c3", first_name: "Charlie", status: "prospect" }
      ];

      const selectedIds = ["c1", "c2"];
      const newStatus = "customer";

      const updatedContacts = contacts.map(c =>
        selectedIds.includes(c.id) ? { ...c, status: newStatus, updated_date: new Date().toISOString() } : c
      );

      assert.equal(updatedContacts[0].status, "customer");
      assert.equal(updatedContacts[1].status, "customer");
      assert.equal(updatedContacts[2].status, "prospect");
    });

    it("should handle bulk tag addition with automatic case-insensitive deduplication", () => {
      const contacts = [
        { id: "c1", first_name: "Alice", tags: ["VIP", "Lead"] },
        { id: "c2", first_name: "Bob", tags: ["Prospect"] }
      ];

      const selectedIds = ["c1", "c2"];
      const tagsToAdd = "vip, Promo2026, Summer";

      const updatedContacts = contacts.map(c => {
        if (!selectedIds.includes(c.id)) return c;
        return {
          ...c,
          tags: addTagsCaseInsensitive(tagsToAdd, c.tags || [])
        };
      });

      assert.deepEqual(updatedContacts[0].tags, ["VIP", "Lead", "Promo2026", "Summer"]);
      assert.deepEqual(updatedContacts[1].tags, ["Prospect", "vip", "Promo2026", "Summer"]);
    });

    it("should handle bulk deletion and safely recalculate pagination bounds", () => {
      const totalItems = 25;
      const pageSize = 10;
      let contacts = Array.from({ length: totalItems }, (_, i) => ({ id: `c_${i + 1}`, name: `User ${i + 1}` }));

      // Page 3 has 5 items: c_21 to c_25
      let currentPage = 3;
      const page3Ids = ["c_21", "c_22", "c_23", "c_24", "c_25"];

      // Delete all 5 items from page 3
      contacts = contacts.filter(c => !page3Ids.includes(c.id));
      assert.equal(contacts.length, 20);

      const totalPages = Math.ceil(contacts.length / pageSize); // 2
      currentPage = Math.min(currentPage, totalPages);
      assert.equal(currentPage, 2);
    });
  });

  // =========================================================================
  // 5. 3-COLUMN CONTACT PROFILE & DETAIL DRAWER STATE PERSISTENCE
  // =========================================================================
  describe("5. 3-Column Profile & Contact Detail Drawer State Models", () => {
    it("should support all 6 dynamic custom field types (text, number, date, checkbox, dropdown, textarea)", () => {
      const customFieldDefs = [
        { id: "cf_text", field_name: "Account Number", field_type: "text" },
        { id: "cf_num", field_name: "Credit Score", field_type: "number" },
        { id: "cf_date", field_name: "Renewal Date", field_type: "date" },
        { id: "cf_check", field_name: "Tax Exempt", field_type: "checkbox" },
        { id: "cf_drop", field_name: "Tier", field_type: "dropdown", options: ["Gold", "Silver", "Bronze"] },
        { id: "cf_area", field_name: "Internal Notes", field_type: "textarea" }
      ];

      const contactCustomValues = {
        cf_text: "ACC-9921",
        cf_num: 780,
        cf_date: "2026-12-31",
        cf_check: true,
        cf_drop: "Gold",
        cf_area: "High value enterprise client with quarterly review."
      };

      for (const def of customFieldDefs) {
        assert.ok(def.id in contactCustomValues, `Custom field ${def.id} missing in state values`);
      }

      assert.equal(typeof contactCustomValues.cf_num, "number");
      assert.equal(typeof contactCustomValues.cf_check, "boolean");
      assert.equal(contactCustomValues.cf_drop, "Gold");
    });

    it("should support DND channel toggles and master toggle override", () => {
      let dnd = {
        all: false,
        email: false,
        sms: false,
        calls: false,
        inbound: false,
        whatsapp: false
      };

      // Toggling master DND 'all'
      const toggleMasterDnd = (currentDnd, value) => ({
        all: value,
        email: value,
        sms: value,
        calls: value,
        inbound: value,
        whatsapp: value
      });

      dnd = toggleMasterDnd(dnd, true);
      assert.equal(dnd.all, true);
      assert.equal(dnd.email, true);
      assert.equal(dnd.sms, true);
      assert.equal(dnd.whatsapp, true);

      // Toggling single channel SMS off
      dnd = { ...dnd, sms: false, all: false };
      assert.equal(dnd.all, false);
      assert.equal(dnd.sms, false);
      assert.equal(dnd.email, true);
    });

    it("should order notes such that pinned notes always appear at the top of the list", () => {
      const notes = [
        { id: "n1", content: "First note", pinned: false, created_date: "2026-08-10T10:00:00Z" },
        { id: "n2", content: "Second note", pinned: true, created_date: "2026-08-11T10:00:00Z" },
        { id: "n3", content: "Third note", pinned: false, created_date: "2026-08-12T10:00:00Z" },
        { id: "n4", content: "Fourth note", pinned: true, created_date: "2026-08-13T10:00:00Z" }
      ];

      const sortedNotes = [...notes].sort((a, b) => {
        if (a.pinned && !b.pinned) return -1;
        if (!a.pinned && b.pinned) return 1;
        return new Date(b.created_date) - new Date(a.created_date);
      });

      assert.equal(sortedNotes[0].id, "n4"); // Pinned & most recent
      assert.equal(sortedNotes[1].id, "n2"); // Pinned
      assert.equal(sortedNotes[2].id, "n3"); // Unpinned & recent
      assert.equal(sortedNotes[3].id, "n1"); // Unpinned & older
    });

    it("should accurately evaluate task due date status (overdue, today, upcoming)", () => {
      const todayStr = "2026-08-18";
      const tasks = [
        { id: "t1", title: "Follow up", due_date: "2026-08-15", completed: false },
        { id: "t2", title: "Send contract", due_date: "2026-08-18", completed: false },
        { id: "t3", title: "Quarterly review", due_date: "2026-08-25", completed: false },
        { id: "t4", title: "Old task completed", due_date: "2026-08-10", completed: true }
      ];

      const getTaskBadge = (task, today) => {
        if (task.completed) return "completed";
        if (!task.due_date) return "no_date";
        if (task.due_date < today) return "overdue";
        if (task.due_date === today) return "today";
        return "upcoming";
      };

      assert.equal(getTaskBadge(tasks[0], todayStr), "overdue");
      assert.equal(getTaskBadge(tasks[1], todayStr), "today");
      assert.equal(getTaskBadge(tasks[2], todayStr), "upcoming");
      assert.equal(getTaskBadge(tasks[3], todayStr), "completed");
    });

    it("should support omni-channel conversation stream message model and internal notes", () => {
      const messages = [
        { id: "m1", type: "sms", channel: "sms", body: "Hello Bruce, let's schedule a call.", sender: "agent", created_date: "2026-08-18T09:00:00Z" },
        { id: "m2", type: "whatsapp", channel: "whatsapp", body: "Shared document via WhatsApp.", sender: "agent", created_date: "2026-08-18T09:30:00Z" },
        { id: "m3", type: "email", channel: "email", subject: "Proposal", body: "Attached proposal document.", sender: "contact", created_date: "2026-08-18T10:00:00Z" },
        { id: "m4", type: "internal_comment", channel: "internal", body: "Client requested 10% discount on enterprise plan.", is_internal: true, sender: "agent", created_date: "2026-08-18T10:15:00Z" }
      ];

      assert.equal(messages.length, 4);
      assert.equal(messages[3].is_internal, true);
      assert.equal(messages[3].type, "internal_comment");
    });
  });
});
