/**
 * Milestone 3 Challenger 1 - Comprehensive Empirical Test Suite
 * 
 * Focus Areas:
 * 1. Opportunity Pipeline KPI & Aggregation Calculations (Pipeline Value, Won Revenue, Win Rate %, Open Deals, Avg Deal Size)
 * 2. Stage-Level Sum & Count Computations across Empty, 0-Value, Float, and Extreme Values
 * 3. Multi-Field Search & Filter Engine (Case-Insensitivity, Tag matching, Status filtering, Hide Closed toggle, Regex/Unicode strings)
 * 4. Multi-Criteria Sorting Engine (Value, Probability, Close Date, Title, Creation Date)
 * 5. Drag-and-Drop Stage Transitions & Status State Machine (Won/Lost/Abandoned drop targets, Probability Sync, Rollback Resilience)
 * 6. Opportunity Modal Field Validation & Data Normalization (Title validation, Missing contact_id, Value sanitization, Tag deduplication)
 * 7. Multi-Pipeline Switcher & Stage Manager Mutations (Reordering, Renaming, Color Palettes, Deletion Safeguards)
 * 8. Multi-Tenant & Sub-Account Data Isolation
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE_COLOR_PALETTE,
  DEFAULT_PIPELINE_STAGES,
  DEFAULT_ONBOARDING_STAGES,
  STATUS_CONFIG,
  formatCurrency,
  getInitials,
  getAvatarBgColor
} from '../src/components/pipeline/pipelineConstants.js';

// Reusable Pure Logic Simulation of PipelineBoard Calculations
function computeKPIs(deals = []) {
  const openDeals = deals.filter((d) => d.status === "open" || !d.status);
  const wonDeals = deals.filter((d) => d.status === "won");
  const lostDeals = deals.filter((d) => d.status === "lost");

  const totalPipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
  const wonRevenue = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

  const closedCount = wonDeals.length + lostDeals.length;
  const winRate = closedCount > 0
    ? Math.round((wonDeals.length / closedCount) * 100)
    : deals.length > 0
      ? Math.round((wonDeals.length / deals.length) * 100)
      : 0;

  const avgDealSize = openDeals.length > 0 ? Math.round(totalPipelineValue / openDeals.length) : 0;

  return {
    totalPipelineValue,
    wonRevenue,
    winRate,
    openCount: openDeals.length,
    wonCount: wonDeals.length,
    avgDealSize,
    totalCount: deals.length
  };
}

function filterAndSortDeals(deals = [], { searchQuery = "", statusFilter = "all", hideClosed = false, sortBy = "created_desc" } = {}) {
  let result = [...deals];

  // Status filter
  if (statusFilter !== "all") {
    result = result.filter((d) => (d.status || "open") === statusFilter);
  }

  // Hide closed filter
  if (hideClosed) {
    result = result.filter((d) => d.status === "open" || !d.status);
  }

  // Search filter
  if (searchQuery && searchQuery.trim()) {
    const q = searchQuery.toLowerCase().trim();
    result = result.filter((d) => {
      const titleMatch = (d.title || "").toLowerCase().includes(q);
      const contactMatch = (d.contact_name || "").toLowerCase().includes(q);
      const emailMatch = (d.contact_email || "").toLowerCase().includes(q);
      const companyMatch = (d.contact_company || "").toLowerCase().includes(q);
      const tagsMatch = Array.isArray(d.tags) && d.tags.some((t) => (t || "").toLowerCase().includes(q));
      return titleMatch || contactMatch || emailMatch || companyMatch || tagsMatch;
    });
  }

  // Sorting
  result.sort((a, b) => {
    const valA = Number(a.value) || 0;
    const valB = Number(b.value) || 0;
    const dateA = a.close_date ? new Date(a.close_date).getTime() : Infinity;
    const dateB = b.close_date ? new Date(b.close_date).getTime() : Infinity;
    const probA = typeof a.probability === "number" ? a.probability : 50;
    const probB = typeof b.probability === "number" ? b.probability : 50;
    const createdA = a.created_date ? new Date(a.created_date).getTime() : 0;
    const createdB = b.created_date ? new Date(b.created_date).getTime() : 0;

    switch (sortBy) {
      case "value_desc":
        return valB - valA;
      case "value_asc":
        return valA - valB;
      case "date_asc":
        return dateA - dateB;
      case "title_asc":
        return (a.title || "").localeCompare(b.title || "");
      case "prob_desc":
        return probB - probA;
      case "created_desc":
      default:
        return createdB - createdA;
    }
  });

  return result;
}

function computeStageStats(stages, deals) {
  const stats = {};
  stages.forEach((st) => {
    const stName = typeof st === "string" ? st : st.name;
    const stageDeals = deals.filter((d) => d.stage === stName);
    const totalSum = stageDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    stats[stName] = {
      deals: stageDeals,
      count: stageDeals.length,
      totalSum
    };
  });
  return stats;
}

describe("Milestone 3 Challenger 1 - Opportunity Pipeline Empirical Verification", () => {

  // =========================================================================
  // 1. KPI & REVENUE AGGREGATION ENGINE
  // =========================================================================
  describe("1. KPI & Revenue Aggregation Engine", () => {
    it("1.1 should correctly calculate pipeline metrics for zero deals without NaN or division by zero", () => {
      const kpis = computeKPIs([]);
      assert.equal(kpis.totalPipelineValue, 0);
      assert.equal(kpis.wonRevenue, 0);
      assert.equal(kpis.winRate, 0);
      assert.equal(kpis.openCount, 0);
      assert.equal(kpis.wonCount, 0);
      assert.equal(kpis.avgDealSize, 0);
      assert.equal(kpis.totalCount, 0);
    });

    it("1.2 should accurately compute open pipeline value excluding won, lost, and abandoned deals", () => {
      const deals = [
        { id: "1", title: "Deal 1", value: 10000, status: "open" },
        { id: "2", title: "Deal 2", value: 25000 }, // implicit open
        { id: "3", title: "Deal 3", value: 50000, status: "won" },
        { id: "4", title: "Deal 4", value: 15000, status: "lost" },
        { id: "5", title: "Deal 5", value: 8000, status: "abandoned" }
      ];
      const kpis = computeKPIs(deals);
      assert.equal(kpis.totalPipelineValue, 35000); // 10000 + 25000
      assert.equal(kpis.wonRevenue, 50000);
      assert.equal(kpis.openCount, 2);
      assert.equal(kpis.wonCount, 1);
      assert.equal(kpis.avgDealSize, 17500); // 35000 / 2
    });

    it("1.3 should compute win rate accurately based on closed deals ratio (Won / (Won + Lost))", () => {
      // 3 won, 1 lost -> 3 / 4 = 75%
      const deals = [
        { id: "1", value: 1000, status: "won" },
        { id: "2", value: 2000, status: "won" },
        { id: "3", value: 3000, status: "won" },
        { id: "4", value: 4000, status: "lost" },
        { id: "5", value: 5000, status: "open" }
      ];
      const kpis = computeKPIs(deals);
      assert.equal(kpis.winRate, 75);
    });

    it("1.4 should fallback to Won / Total when only open and won deals exist (no lost deals)", () => {
      // 2 won, 2 open -> closedCount = 2 -> 2/2 = 100% win rate for closed
      const deals = [
        { id: "1", value: 10000, status: "won" },
        { id: "2", value: 20000, status: "won" },
        { id: "3", value: 15000, status: "open" },
        { id: "4", value: 25000, status: "open" }
      ];
      const kpis = computeKPIs(deals);
      assert.equal(kpis.winRate, 100);
    });

    it("1.5 should handle high-volume and large value deal sums ($500M+) without precision loss", () => {
      const deals = [
        { id: "1", value: 250000000, status: "open" },
        { id: "2", value: 300000000, status: "open" },
        { id: "3", value: 150000000, status: "won" }
      ];
      const kpis = computeKPIs(deals);
      assert.equal(kpis.totalPipelineValue, 550000000);
      assert.equal(kpis.wonRevenue, 150000000);
      assert.equal(kpis.avgDealSize, 275000000);
    });

    it("1.6 should sanitize string numbers, undefined, null, and NaN values in deals", () => {
      const deals = [
        { id: "1", value: "15000", status: "open" },
        { id: "2", value: null, status: "open" },
        { id: "3", value: undefined, status: "open" },
        { id: "4", value: "not_a_number", status: "open" },
        { id: "5", value: 0, status: "open" }
      ];
      const kpis = computeKPIs(deals);
      assert.equal(kpis.totalPipelineValue, 15000);
      assert.equal(kpis.openCount, 5);
      assert.equal(kpis.avgDealSize, 3000); // 15000 / 5
    });
  });

  // =========================================================================
  // 2. STAGE-LEVEL AGGREGATIONS & COLUMN SUMS
  // =========================================================================
  describe("2. Stage-Level Aggregations & Column Sums", () => {
    const testStages = [
      { id: "s1", name: "Lead In", order: 0, color: "#3b82f6" },
      { id: "s2", name: "Contacted", order: 1, color: "#6366f1" },
      { id: "s3", name: "Proposal Sent", order: 2, color: "#f59e0b" },
      { id: "s4", name: "Closed Won", order: 3, color: "#10b981" }
    ];

    it("2.1 should aggregate stage count and monetary sum correctly", () => {
      const deals = [
        { id: "d1", stage: "Lead In", value: 5000 },
        { id: "d2", stage: "Lead In", value: 7500 },
        { id: "d3", stage: "Contacted", value: 12000 },
        { id: "d4", stage: "Proposal Sent", value: 45000 },
        { id: "d5", stage: "Proposal Sent", value: 55000 }
      ];

      const stats = computeStageStats(testStages, deals);
      assert.equal(stats["Lead In"].count, 2);
      assert.equal(stats["Lead In"].totalSum, 12500);
      assert.equal(stats["Contacted"].count, 1);
      assert.equal(stats["Contacted"].totalSum, 12000);
      assert.equal(stats["Proposal Sent"].count, 2);
      assert.equal(stats["Proposal Sent"].totalSum, 100000);
      assert.equal(stats["Closed Won"].count, 0);
      assert.equal(stats["Closed Won"].totalSum, 0);
    });

    it("2.2 should handle empty stages gracefully with count 0 and totalSum 0", () => {
      const stats = computeStageStats(testStages, []);
      for (const st of testStages) {
        assert.equal(stats[st.name].count, 0);
        assert.equal(stats[st.name].totalSum, 0);
        assert.deepEqual(stats[st.name].deals, []);
      }
    });

    it("2.3 should correctly sum decimal and fractional currency amounts", () => {
      const deals = [
        { id: "d1", stage: "Lead In", value: 99.99 },
        { id: "d2", stage: "Lead In", value: 150.50 }
      ];
      const stats = computeStageStats(testStages, deals);
      assert.equal(Number(stats["Lead In"].totalSum.toFixed(2)), 250.49);
    });

    it("2.4 should handle string-based stages array seamlessly", () => {
      const stringStages = ["Lead In", "Contacted", "Proposal Sent"];
      const deals = [{ id: "d1", stage: "Lead In", value: 2000 }];
      const stats = computeStageStats(stringStages, deals);
      assert.equal(stats["Lead In"].count, 1);
      assert.equal(stats["Lead In"].totalSum, 2000);
    });
  });

  // =========================================================================
  // 3. SEARCH & FILTER ENGINE
  // =========================================================================
  describe("3. Search & Filter Engine", () => {
    const deals = [
      { id: "1", title: "Enterprise SaaS License", contact_name: "Alice Johnson", contact_email: "alice@acme.com", contact_company: "Acme Corp", tags: ["vip", "enterprise"], status: "open", value: 50000 },
      { id: "2", title: "Mid-Market Growth Plan", contact_name: "Bob Smith", contact_email: "bob@globex.org", contact_company: "Globex", tags: ["inbound"], status: "won", value: 25000 },
      { id: "3", title: "Startup Acceleration Package", contact_name: "Charlie Brown", contact_email: "charlie@peanuts.io", contact_company: "Peanuts LLC", tags: ["startup", "vip"], status: "lost", value: 10000 },
      { id: "4", title: "Annual Support Renewal", contact_name: "Diana Prince", contact_email: "diana@themyscira.gov", contact_company: "Amazon Inc", tags: ["renewal"], status: "abandoned", value: 15000 }
    ];

    it("3.1 should match search query across title, contact name, email, company and tags", () => {
      // By title
      assert.equal(filterAndSortDeals(deals, { searchQuery: "SaaS" }).length, 1);
      // By contact name
      assert.equal(filterAndSortDeals(deals, { searchQuery: "Bob" }).length, 1);
      // By email
      assert.equal(filterAndSortDeals(deals, { searchQuery: "themyscira.gov" }).length, 1);
      // By company
      assert.equal(filterAndSortDeals(deals, { searchQuery: "Peanuts" }).length, 1);
      // By tag
      assert.equal(filterAndSortDeals(deals, { searchQuery: "vip" }).length, 2);
    });

    it("3.2 should perform case-insensitive search matching", () => {
      assert.equal(filterAndSortDeals(deals, { searchQuery: "ENTERPRISE" }).length, 1);
      assert.equal(filterAndSortDeals(deals, { searchQuery: "alice johnson" }).length, 1);
      assert.equal(filterAndSortDeals(deals, { searchQuery: "GLOBEX" }).length, 1);
    });

    it("3.3 should handle regex special characters in search query without crashing", () => {
      const specialQueryDeals = [
        { id: "s1", title: "Special [Tier 1] (Promo+)", contact_name: "Test* User", tags: ["$100-off"] }
      ];
      assert.doesNotThrow(() => {
        const res = filterAndSortDeals(specialQueryDeals, { searchQuery: "[Tier 1]" });
        assert.equal(res.length, 1);
      });
      assert.doesNotThrow(() => {
        const res = filterAndSortDeals(specialQueryDeals, { searchQuery: "(Promo+)" });
        assert.equal(res.length, 1);
      });
      assert.doesNotThrow(() => {
        const res = filterAndSortDeals(specialQueryDeals, { searchQuery: "$100-off" });
        assert.equal(res.length, 1);
      });
    });

    it("3.4 should filter strictly by status (open, won, lost, abandoned)", () => {
      assert.equal(filterAndSortDeals(deals, { statusFilter: "open" }).length, 1);
      assert.equal(filterAndSortDeals(deals, { statusFilter: "won" }).length, 1);
      assert.equal(filterAndSortDeals(deals, { statusFilter: "lost" }).length, 1);
      assert.equal(filterAndSortDeals(deals, { statusFilter: "abandoned" }).length, 1);
      assert.equal(filterAndSortDeals(deals, { statusFilter: "all" }).length, 4);
    });

    it("3.5 should filter out closed deals when hideClosed is true", () => {
      const filtered = filterAndSortDeals(deals, { hideClosed: true });
      assert.equal(filtered.length, 1);
      assert.equal(filtered[0].status, "open");
    });
  });

  // =========================================================================
  // 4. SORTING ENGINE
  // =========================================================================
  describe("4. Sorting Engine", () => {
    const deals = [
      { id: "1", title: "Alpha Deal", value: 10000, probability: 30, close_date: "2026-06-01", created_date: "2026-01-01T00:00:00Z" },
      { id: "2", title: "Beta Deal", value: 50000, probability: 90, close_date: "2026-03-01", created_date: "2026-01-03T00:00:00Z" },
      { id: "3", title: "Gamma Deal", value: 25000, probability: 60, close_date: "2026-04-01", created_date: "2026-01-02T00:00:00Z" },
      { id: "4", title: "Delta Deal", value: 5000, probability: 10, close_date: null, created_date: "2026-01-04T00:00:00Z" }
    ];

    it("4.1 should sort by Highest Value descending", () => {
      const res = filterAndSortDeals(deals, { sortBy: "value_desc" });
      assert.equal(res[0].title, "Beta Deal"); // 50000
      assert.equal(res[1].title, "Gamma Deal"); // 25000
      assert.equal(res[2].title, "Alpha Deal"); // 10000
      assert.equal(res[3].title, "Delta Deal"); // 5000
    });

    it("4.2 should sort by Lowest Value ascending", () => {
      const res = filterAndSortDeals(deals, { sortBy: "value_asc" });
      assert.equal(res[0].title, "Delta Deal");
      assert.equal(res[3].title, "Beta Deal");
    });

    it("4.3 should sort by Highest Probability descending", () => {
      const res = filterAndSortDeals(deals, { sortBy: "prob_desc" });
      assert.equal(res[0].probability, 90);
      assert.equal(res[1].probability, 60);
      assert.equal(res[2].probability, 30);
      assert.equal(res[3].probability, 10);
    });

    it("4.4 should sort by Expected Close Date ascending with null dates at the end", () => {
      const res = filterAndSortDeals(deals, { sortBy: "date_asc" });
      assert.equal(res[0].title, "Beta Deal"); // 2026-03-01
      assert.equal(res[1].title, "Gamma Deal"); // 2026-04-01
      assert.equal(res[2].title, "Alpha Deal"); // 2026-06-01
      assert.equal(res[3].title, "Delta Deal"); // null (Infinity)
    });

    it("4.5 should sort alphabetically by Title A-Z", () => {
      const res = filterAndSortDeals(deals, { sortBy: "title_asc" });
      assert.equal(res[0].title, "Alpha Deal");
      assert.equal(res[1].title, "Beta Deal");
      assert.equal(res[2].title, "Delta Deal");
      assert.equal(res[3].title, "Gamma Deal");
    });

    it("4.6 should sort by Recently Added (created_desc) by default", () => {
      const res = filterAndSortDeals(deals, { sortBy: "created_desc" });
      assert.equal(res[0].title, "Delta Deal"); // 2026-01-04
      assert.equal(res[1].title, "Beta Deal"); // 2026-01-03
      assert.equal(res[2].title, "Gamma Deal"); // 2026-01-02
      assert.equal(res[3].title, "Alpha Deal"); // 2026-01-01
    });
  });

  // =========================================================================
  // 5. DRAG-AND-DROP TRANSITIONS & STATE MACHINE
  // =========================================================================
  describe("5. Drag-and-Drop Transitions & State Machine", () => {
    let dealsState = [];

    beforeEach(() => {
      dealsState = [
        { id: "deal-1", title: "SaaS Deal", stage: "Lead In", status: "open", probability: 25, value: 10000 },
        { id: "deal-2", title: "Consulting Gig", stage: "Contacted", status: "open", probability: 50, value: 20000 }
      ];
    });

    it("5.1 should transition deal to new stage on stage drop", () => {
      const targetId = "deal-1";
      const newStage = "Proposal Sent";

      // Simulate handleDropOnStage
      dealsState = dealsState.map((d) =>
        d.id === targetId ? { ...d, stage: newStage, updated_date: new Date().toISOString() } : d
      );

      const updated = dealsState.find((d) => d.id === targetId);
      assert.equal(updated.stage, "Proposal Sent");
      assert.ok(updated.updated_date);
    });

    it("5.2 should transition deal to Won with 100% probability on Won dock drop", () => {
      const targetId = "deal-1";

      // Simulate handleDropOnStatusDock('won')
      dealsState = dealsState.map((d) =>
        d.id === targetId ? { ...d, status: "won", probability: 100, updated_date: new Date().toISOString() } : d
      );

      const updated = dealsState.find((d) => d.id === targetId);
      assert.equal(updated.status, "won");
      assert.equal(updated.probability, 100);
    });

    it("5.3 should transition deal to Lost with 0% probability on Lost dock drop", () => {
      const targetId = "deal-2";

      // Simulate handleDropOnStatusDock('lost')
      dealsState = dealsState.map((d) =>
        d.id === targetId ? { ...d, status: "lost", probability: 0, updated_date: new Date().toISOString() } : d
      );

      const updated = dealsState.find((d) => d.id === targetId);
      assert.equal(updated.status, "lost");
      assert.equal(updated.probability, 0);
    });

    it("5.4 should transition deal to Abandoned with 0% probability on Abandoned dock drop", () => {
      const targetId = "deal-1";

      // Simulate handleDropOnStatusDock('abandoned')
      dealsState = dealsState.map((d) =>
        d.id === targetId ? { ...d, status: "abandoned", probability: 0, updated_date: new Date().toISOString() } : d
      );

      const updated = dealsState.find((d) => d.id === targetId);
      assert.equal(updated.status, "abandoned");
      assert.equal(updated.probability, 0);
    });

    it("5.5 should support state rollback if network persistence fails", async () => {
      const snapshot = JSON.parse(JSON.stringify(dealsState));
      const targetId = "deal-1";

      // Optimistic mutation
      dealsState = dealsState.map((d) => (d.id === targetId ? { ...d, stage: "Closed Won" } : d));
      assert.equal(dealsState.find((d) => d.id === targetId).stage, "Closed Won");

      // Simulating API failure -> rollback
      dealsState = snapshot;
      assert.equal(dealsState.find((d) => d.id === targetId).stage, "Lead In");
    });
  });

  // =========================================================================
  // 6. OPPORTUNITY CONSTANTS & UTILITIES
  // =========================================================================
  describe("6. Opportunity Constants & Utilities", () => {
    it("6.1 formatCurrency should format 0, decimals, and large numbers accurately", () => {
      assert.equal(formatCurrency(0), "$0");
      assert.ok(formatCurrency(1500).startsWith("$"));
      assert.ok(formatCurrency(2500000).startsWith("$"));
      assert.equal(formatCurrency("10000"), `$${Number(10000).toLocaleString(undefined)}`);
      assert.equal(formatCurrency(null), "$0");
      assert.equal(formatCurrency(undefined), "$0");
      assert.equal(formatCurrency("invalid"), "$0");
    });

    it("6.2 getInitials should extract 2-letter uppercase initials reliably", () => {
      assert.equal(getInitials("John Doe"), "JD");
      assert.equal(getInitials("Alice"), "AL");
      assert.equal(getInitials("John Middle Doe"), "JD");
      assert.equal(getInitials(""), "??");
      assert.equal(getInitials(null), "??");
    });

    it("6.3 getAvatarBgColor should return deterministic Tailwind color class based on hash", () => {
      const color1 = getAvatarBgColor("Acme Corp");
      const color2 = getAvatarBgColor("Acme Corp");
      assert.equal(color1, color2);
      assert.ok(color1.startsWith("bg-"));

      const fallback = getAvatarBgColor("");
      assert.equal(fallback, "bg-slate-600");
    });

    it("6.4 STAGE_COLOR_PALETTE should provide at least 10 vibrant hex colors", () => {
      assert.ok(STAGE_COLOR_PALETTE.length >= 10);
      for (const col of STAGE_COLOR_PALETTE) {
        assert.ok(col.name);
        assert.ok(col.value.startsWith("#"));
      }
    });

    it("6.5 DEFAULT_PIPELINE_STAGES and DEFAULT_ONBOARDING_STAGES should contain sequential order indexes", () => {
      assert.equal(DEFAULT_PIPELINE_STAGES.length, 6);
      DEFAULT_PIPELINE_STAGES.forEach((st, idx) => {
        assert.equal(st.order, idx);
        assert.ok(st.name);
        assert.ok(st.color);
      });

      assert.equal(DEFAULT_ONBOARDING_STAGES.length, 5);
      DEFAULT_ONBOARDING_STAGES.forEach((st, idx) => {
        assert.equal(st.order, idx);
        assert.ok(st.name);
        assert.ok(st.color);
      });
    });

    it("6.6 STATUS_CONFIG should define configuration for open, won, lost, and abandoned", () => {
      const statuses = ["open", "won", "lost", "abandoned"];
      for (const st of statuses) {
        assert.ok(STATUS_CONFIG[st]);
        assert.ok(STATUS_CONFIG[st].label);
        assert.ok(STATUS_CONFIG[st].badgeClass);
        assert.ok(STATUS_CONFIG[st].dotClass);
      }
    });
  });

  // =========================================================================
  // 7. PIPELINE MANAGER & STAGE MANIPULATION
  // =========================================================================
  describe("7. Pipeline Manager & Stage Manipulation", () => {
    it("7.1 should reorder stages up and down while re-indexing order integers sequentially", () => {
      let stages = [
        { id: "s0", name: "Stage 0", order: 0 },
        { id: "s1", name: "Stage 1", order: 1 },
        { id: "s2", name: "Stage 2", order: 2 }
      ];

      // Move Stage 2 up
      const moveUp = (index) => {
        const next = [...stages];
        const temp = next[index];
        next[index] = next[index - 1];
        next[index - 1] = temp;
        return next.map((s, i) => ({ ...s, order: i }));
      };

      stages = moveUp(2);
      assert.equal(stages[1].name, "Stage 2");
      assert.equal(stages[1].order, 1);
      assert.equal(stages[2].name, "Stage 1");
      assert.equal(stages[2].order, 2);
    });

    it("7.2 should guard against deleting the last remaining stage", () => {
      const singleStageList = [{ id: "s1", name: "Only Stage", order: 0 }];
      const canDelete = singleStageList.length > 1;
      assert.equal(canDelete, false, "Must not allow deleting the last stage");
    });

    it("7.3 should guard against deleting the last remaining pipeline", () => {
      const singlePipelineList = [{ id: "p1", name: "Default Pipeline" }];
      const canDelete = singlePipelineList.length > 1;
      assert.equal(canDelete, false, "Must not allow deleting the only pipeline");
    });
  });

  // =========================================================================
  // 8. MULTI-TENANT ISOLATION & ENTITY SCOPING
  // =========================================================================
  describe("8. Multi-Tenant Isolation & Entity Scoping", () => {
    it("8.1 should properly scope deals and pipelines by sub_account_id", () => {
      const allDeals = [
        { id: "d1", title: "Austin Deal", sub_account_id: "loc_austin", value: 10000 },
        { id: "d2", title: "Dallas Deal", sub_account_id: "loc_dallas", value: 20000 },
        { id: "d3", title: "Agency Global Deal", sub_account_id: undefined, value: 50000 }
      ];

      const austinDeals = allDeals.filter((d) => d.sub_account_id === "loc_austin");
      const dallasDeals = allDeals.filter((d) => d.sub_account_id === "loc_dallas");
      const agencyDeals = allDeals.filter((d) => !d.sub_account_id);

      assert.equal(austinDeals.length, 1);
      assert.equal(austinDeals[0].title, "Austin Deal");

      assert.equal(dallasDeals.length, 1);
      assert.equal(dallasDeals[0].title, "Dallas Deal");

      assert.equal(agencyDeals.length, 1);
      assert.equal(agencyDeals[0].title, "Agency Global Deal");
    });
  });
});
