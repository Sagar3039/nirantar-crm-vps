import "./helpers/src-loader.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const {
  DEFAULT_FILTERS,
  normalizeFilters,
  applyFilters,
  countActiveFilters
} = await import("../src/components/pipeline/board/boardModel.js");

describe("Audit Fixes: Pipeline boardModel filters", () => {
  it("DEFAULT_FILTERS includes expected close date and lost reasons", () => {
    assert.equal(DEFAULT_FILTERS.expectedCloseFrom, "");
    assert.equal(DEFAULT_FILTERS.expectedCloseTo, "");
    assert.deepEqual(DEFAULT_FILTERS.lostReasons, []);
  });

  it("normalizeFilters retains expected close date and lost reasons", () => {
    const raw = {
      expectedCloseFrom: "2026-12-01",
      expectedCloseTo: "2026-12-31",
      lostReasons: ["Budget", "Competitor"]
    };
    const norm = normalizeFilters(raw);
    assert.equal(norm.expectedCloseFrom, "2026-12-01");
    assert.equal(norm.expectedCloseTo, "2026-12-31");
    assert.deepEqual(norm.lostReasons, ["Budget", "Competitor"]);
  });

  it("countActiveFilters increments when expected close date or lost reasons are set", () => {
    const emptyCount = countActiveFilters(DEFAULT_FILTERS);
    assert.equal(emptyCount, 0);

    const withDate = countActiveFilters({ ...DEFAULT_FILTERS, expectedCloseFrom: "2026-12-01" });
    assert.equal(withDate, 1);

    const withLost = countActiveFilters({ ...DEFAULT_FILTERS, lostReasons: ["Pricing"] });
    assert.equal(withLost, 1);
  });

  it("applyFilters filters deals by expected close date range", () => {
    const deals = [
      { id: "d1", status: "open", expected_close_date: "2026-12-15" },
      { id: "d2", status: "open", expected_close_date: "2027-01-10" },
      { id: "d3", status: "open" }
    ];

    const filtered = applyFilters(deals, {
      ...DEFAULT_FILTERS,
      expectedCloseFrom: "2026-12-01",
      expectedCloseTo: "2026-12-31"
    });

    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, "d1");
  });

  it("applyFilters filters deals by lost reasons", () => {
    const deals = [
      { id: "d1", status: "lost", lost_reason: "Price too high" },
      { id: "d2", status: "lost", lost_reason: "Chose competitor" },
      { id: "d3", status: "lost" }
    ];

    const filtered = applyFilters(deals, {
      ...DEFAULT_FILTERS,
      status: "all",
      lostReasons: ["Price too high"]
    });

    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, "d1");
  });
});

describe("Audit Fixes: Sites formModel & System Email Templates", async () => {
  const { FIELD_TYPES, validateFields } = await import("../src/components/sites/formModel.js");
  const { SYSTEM_EMAIL_TEMPLATES, TEMPLATE_CATEGORIES } = await import("../src/components/marketing/systemEmailTemplates.js");

  it("FIELD_TYPES includes file, signature, and captcha", () => {
    const types = FIELD_TYPES.map((f) => f.type);
    assert.ok(types.includes("file"));
    assert.ok(types.includes("signature"));
    assert.ok(types.includes("captcha"));
  });

  it("validateFields validates captcha verification", () => {
    const fields = [{ id: "c1", type: "captcha", label: "Captcha" }];
    const unverified = validateFields(fields, { c1: false });
    assert.ok(unverified.c1);

    const verified = validateFields(fields, { c1: true });
    assert.equal(Object.keys(verified).length, 0);
  });

  it("system email templates are populated with categories", () => {
    assert.ok(SYSTEM_EMAIL_TEMPLATES.length >= 5);
    assert.ok(TEMPLATE_CATEGORIES.length >= 5);
    for (const t of SYSTEM_EMAIL_TEMPLATES) {
      assert.ok(t.id);
      assert.ok(t.name);
      assert.ok(t.subject);
      assert.ok(Array.isArray(t.blocks));
    }
  });
});
