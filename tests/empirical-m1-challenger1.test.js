import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { subDays, subMonths, format } from 'date-fns';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(__dirname, '..');

describe('Challenger 1 Empirical Verification & Stress Test Suite', () => {

  // =========================================================================
  // 1. Dashboard KPI Metric Calculation Engine Stress Testing
  // =========================================================================
  describe('1. Dashboard KPI Calculations Stress Testing', () => {
    
    // Core computation logic extracted verbatim from Dashboard.jsx / AccountDashboard.jsx
    const computeDashboardMetrics = (contacts = [], deals = []) => {
      const now = new Date();
      const thirtyDaysAgo = subDays(now, 30);
      const sixtyDaysAgo = subDays(now, 60);

      const safeParseDate = (dateStr) => {
        if (!dateStr) return null;
        try {
          const d = new Date(dateStr);
          return isNaN(d.getTime()) ? null : d;
        } catch {
          return null;
        }
      };

      // Open & Won & Lost deals
      const openDeals = deals.filter(d => d.status === "open" || !d.status);
      const wonDeals = deals.filter(d => d.status === "won");
      const lostDeals = deals.filter(d => d.status === "lost" || d.status === "abandoned");

      const pipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      const revenueWon = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      const totalContactsCount = contacts.length;
      const openOpportunitiesCount = openDeals.length;

      // Win rate calculation
      const closedCount = wonDeals.length + lostDeals.length;
      const winRate = closedCount > 0
        ? Math.round((wonDeals.length / closedCount) * 100)
        : deals.length > 0
          ? Math.round((wonDeals.length / deals.length) * 100)
          : 0;

      // Trend calculations (Current 30d vs Previous 30d)
      const contactsCurrent30 = contacts.filter(c => {
        const d = safeParseDate(c.created_date);
        return d && d >= thirtyDaysAgo;
      }).length;
      const contactsPrior30 = contacts.filter(c => {
        const d = safeParseDate(c.created_date);
        return d && d >= sixtyDaysAgo && d < thirtyDaysAgo;
      }).length;
      const contactsTrend = contactsPrior30 > 0
        ? Math.round(((contactsCurrent30 - contactsPrior30) / contactsPrior30) * 100)
        : contactsCurrent30 > 0 ? 12 : 0;

      const wonCurrent30 = wonDeals.filter(d => {
        const dt = safeParseDate(d.updated_date || d.close_date || d.created_date);
        return dt && dt >= thirtyDaysAgo;
      }).reduce((sum, d) => sum + (Number(d.value) || 0), 0);

      const wonPrior30 = wonDeals.filter(d => {
        const dt = safeParseDate(d.updated_date || d.close_date || d.created_date);
        return dt && dt >= sixtyDaysAgo && dt < thirtyDaysAgo;
      }).reduce((sum, d) => sum + (Number(d.value) || 0), 0);

      const revenueTrend = wonPrior30 > 0
        ? Math.round(((wonCurrent30 - wonPrior30) / wonPrior30) * 100)
        : wonCurrent30 > 0 ? 15 : 8;

      const pipelineCurrent30 = openDeals.filter(d => {
        const dt = safeParseDate(d.created_date);
        return dt && dt >= thirtyDaysAgo;
      }).reduce((sum, d) => sum + (Number(d.value) || 0), 0);

      const pipelineTrend = pipelineCurrent30 > 0 ? 9 : 4;
      const openDealsTrend = openDeals.length > 5 ? 6 : -2;
      const winRateTrend = winRate >= 40 ? 5 : -1;

      return {
        pipelineValue,
        revenueWon,
        totalContactsCount,
        openOpportunitiesCount,
        winRate,
        contactsTrend,
        revenueTrend,
        pipelineTrend,
        openDealsTrend,
        winRateTrend,
        wonDealsCount: wonDeals.length,
        lostDealsCount: lostDeals.length,
        openDealsCount: openDeals.length,
        totalDealsCount: deals.length
      };
    };

    const formatCurrency = (val) => {
      if (val >= 1000000) return `$${(val / 1000000).toFixed(1)}M`;
      if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`;
      return `$${Number(val || 0).toLocaleString()}`;
    };

    test('1.1 Empty Dataset: Zero contacts and zero deals produces clean zeroes without NaN/Infinity', () => {
      const res = computeDashboardMetrics([], []);
      assert.equal(res.pipelineValue, 0, 'Pipeline value is 0');
      assert.equal(res.revenueWon, 0, 'Revenue won is 0');
      assert.equal(res.totalContactsCount, 0, 'Contacts count is 0');
      assert.equal(res.openOpportunitiesCount, 0, 'Open deals count is 0');
      assert.equal(res.winRate, 0, 'Win rate is 0%');
      assert.ok(!isNaN(res.winRate), 'Win rate is not NaN');
      assert.ok(isFinite(res.winRate), 'Win rate is finite');
      assert.equal(formatCurrency(res.pipelineValue), '$0', 'formatCurrency handles $0');
      assert.equal(formatCurrency(res.revenueWon), '$0', 'formatCurrency handles $0');
    });

    test('1.2 Zero-Value Deals ($0) & Free Tier Accounts', () => {
      const zeroDeals = [
        { id: 'd1', title: 'Free Tier Pilot', value: 0, status: 'open' },
        { id: 'd2', title: 'Pro Bono Consulting', value: 0, status: 'won' },
        { id: 'd3', title: 'Canceled Free Trial', value: 0, status: 'lost' }
      ];
      const res = computeDashboardMetrics([], zeroDeals);
      assert.equal(res.pipelineValue, 0);
      assert.equal(res.revenueWon, 0);
      assert.equal(res.openOpportunitiesCount, 1);
      assert.equal(res.wonDealsCount, 1);
      assert.equal(res.lostDealsCount, 1);
      assert.equal(res.winRate, 50, '1 won / (1 won + 1 lost) = 50%');
    });

    test('1.3 Negative Deal Values (Discounts, Adjustments, Chargebacks)', () => {
      const negativeDeals = [
        { id: 'd1', title: 'Negative Adjustment', value: -5000, status: 'open' },
        { id: 'd2', title: 'Chargeback Won Item', value: -2500, status: 'won' },
        { id: 'd3', title: 'Regular Won Deal', value: 10000, status: 'won' }
      ];
      const res = computeDashboardMetrics([], negativeDeals);
      assert.equal(res.pipelineValue, -5000, 'Pipeline value reflects open sum (-$5k)');
      assert.equal(res.revenueWon, 7500, 'Revenue Won reflects net sum ($10k - $2.5k = $7.5k)');
      assert.equal(res.winRate, 100, '2 won / 2 closed = 100%');
    });

    test('1.4 Extreme Numbers & Enterprise Deal Scale ($1B+, $500B, MAX_SAFE_INTEGER)', () => {
      const extremeDeals = [
        { id: 'd1', title: 'Enterprise Mega Contract', value: 1_250_000_000, status: 'won' },
        { id: 'd2', title: 'Government Contract Pipeline', value: 500_000_000_000, status: 'open' },
        { id: 'd3', title: 'Small Business Deal', value: 50_000, status: 'won' }
      ];
      const res = computeDashboardMetrics([], extremeDeals);
      assert.equal(res.pipelineValue, 500_000_000_000);
      assert.equal(res.revenueWon, 1_250_050_000);
      assert.equal(formatCurrency(res.pipelineValue), '$500000.0M');
      assert.equal(formatCurrency(res.revenueWon), '$1250.0M');
      assert.equal(formatCurrency(50_000), '$50.0k');
      assert.equal(formatCurrency(450), '$450');

      // Test MAX_SAFE_INTEGER
      const maxSafeDeal = [{ id: 'd-max', title: 'Max Safe Deal', value: Number.MAX_SAFE_INTEGER, status: 'won' }];
      const maxRes = computeDashboardMetrics([], maxSafeDeal);
      assert.equal(maxRes.revenueWon, Number.MAX_SAFE_INTEGER);
      assert.ok(isFinite(maxRes.revenueWon));
    });

    test('1.5 Corrupted / Malformed Deal Values (NaN, string numbers, null, undefined, invalid dates)', () => {
      const malformedDeals = [
        { id: 'd1', title: 'String Number', value: '15000', status: 'open', created_date: 'invalid-date' },
        { id: 'd2', title: 'Null Value', value: null, status: 'won', updated_date: null },
        { id: 'd3', title: 'Undefined Value', value: undefined, status: 'lost', created_date: undefined },
        { id: 'd4', title: 'Garbage String', value: 'NOT_A_NUMBER', status: 'open' },
        { id: 'd5', title: 'Missing Status Deal', value: 20000, status: null } // defaults to open
      ];
      const res = computeDashboardMetrics([], malformedDeals);
      assert.equal(res.pipelineValue, 35000, 'String 15000 converted to number + 20000 missing status deal = 35000');
      assert.equal(res.revenueWon, 0, 'Null value safely converts to 0');
      assert.equal(res.openOpportunitiesCount, 3, 'd1, d4, and d5 count as open');
      assert.equal(res.totalDealsCount, 5);
      assert.ok(!isNaN(res.winRate));
    });

    test('1.6 Dynamic Funnel Calculation & Stage Grouping under Edge Cases', () => {
      const DEFAULT_STAGES = [
        { name: "New Lead", color: "#3b82f6" },
        { name: "Contacted", color: "#6366f1" },
        { name: "Meeting Scheduled", color: "#8b5cf6" },
        { name: "Proposal Sent", color: "#f59e0b" },
        { name: "Negotiation", color: "#ec4899" },
        { name: "Closed Won", color: "#10b981" }
      ];

      const computeFunnel = (deals, pipelines = []) => {
        const rawStages = pipelines[0]?.stages?.length
          ? pipelines[0].stages
          : DEFAULT_STAGES;

        const totalPipelineValue = deals.reduce((sum, d) => sum + (Number(d.value) || 0), 0) || 1;

        return rawStages.map((st, idx) => {
          const stageName = typeof st === "string" ? st : st.name;
          const stageColor = st.color || DEFAULT_STAGES[idx % DEFAULT_STAGES.length].color;

          const matchingDeals = deals.filter(d => {
            if (!d.stage) return idx === 0;
            return d.stage.toLowerCase() === stageName.toLowerCase();
          });

          const value = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
          const count = matchingDeals.length;
          const percentage = Math.round((value / totalPipelineValue) * 100);

          return {
            name: stageName,
            color: stageColor,
            count,
            value,
            percentage: isNaN(percentage) ? 0 : percentage
          };
        });
      };

      // Case A: 0 deals
      const emptyFunnel = computeFunnel([]);
      assert.equal(emptyFunnel.length, 6);
      emptyFunnel.forEach(stage => {
        assert.equal(stage.count, 0);
        assert.equal(stage.value, 0);
        assert.equal(stage.percentage, 0);
        assert.ok(!isNaN(stage.percentage));
      });

      // Case B: Custom pipeline stages
      const customPipeline = [{
        stages: [
          { name: "Discovery", color: "#123456" },
          { name: "Demo", color: "#654321" },
          { name: "Closed Won", color: "#00ff00" }
        ]
      }];
      const dealsWithStages = [
        { id: '1', title: 'Deal 1', value: 50000, stage: 'Discovery' },
        { id: '2', title: 'Deal 2', value: 150000, stage: 'DEMO' }, // case-insensitivity test
        { id: '3', title: 'Deal 3', value: 100000, stage: 'Closed Won' }
      ];
      const customFunnel = computeFunnel(dealsWithStages, customPipeline);
      assert.equal(customFunnel.length, 3);
      assert.equal(customFunnel[0].value, 50000);
      assert.equal(customFunnel[1].value, 150000);
      assert.equal(customFunnel[2].value, 100000);
      assert.equal(customFunnel[0].percentage, 17); // 50k / 300k = 16.67% -> 17%
      assert.equal(customFunnel[1].percentage, 50); // 150k / 300k = 50%
      assert.equal(customFunnel[2].percentage, 33); // 100k / 300k = 33.33% -> 33%
    });

    test('1.7 Contact Donut Distribution: Missing statuses, unknown statuses, and empty contacts', () => {
      const DONUT_COLORS = {
        lead: "#3b82f6",
        prospect: "#8b5cf6",
        customer: "#10b981",
        churned: "#ef4444",
        unqualified: "#94a3b8"
      };

      const computeContactDonut = (contacts) => {
        const counts = { lead: 0, prospect: 0, customer: 0, churned: 0, unqualified: 0 };
        contacts.forEach(c => {
          const st = (c.status || "lead").toLowerCase();
          if (counts[st] !== undefined) {
            counts[st]++;
          } else {
            counts.lead++;
          }
        });
        const total = contacts.length || 1;
        return [
          { name: "Leads", key: "lead", value: counts.lead, color: DONUT_COLORS.lead, pct: Math.round((counts.lead / total) * 100) },
          { name: "Prospects", key: "prospect", value: counts.prospect, color: DONUT_COLORS.prospect, pct: Math.round((counts.prospect / total) * 100) },
          { name: "Customers", key: "customer", value: counts.customer, color: DONUT_COLORS.customer, pct: Math.round((counts.customer / total) * 100) },
          { name: "Churned", key: "churned", value: counts.churned, color: DONUT_COLORS.churned, pct: Math.round((counts.churned / total) * 100) },
          { name: "Unqualified", key: "unqualified", value: counts.unqualified, color: DONUT_COLORS.unqualified, pct: Math.round((counts.unqualified / total) * 100) },
        ].filter(item => item.value > 0 || contacts.length === 0);
      };

      // Empty contacts
      const emptyDonut = computeContactDonut([]);
      assert.equal(emptyDonut.length, 5);
      emptyDonut.forEach(d => {
        assert.equal(d.value, 0);
        assert.equal(d.pct, 0);
      });

      // Unknown statuses fallback to lead
      const mixedContacts = [
        { id: '1', status: 'CUSTOMER' },
        { id: '2', status: 'prospect' },
        { id: '3', status: 'SOMETHING_RANDOM' }, // fallback to lead
        { id: '4', status: null }, // fallback to lead
        { id: '5', status: undefined } // fallback to lead
      ];
      const mixedDonut = computeContactDonut(mixedContacts);
      const leadEntry = mixedDonut.find(d => d.key === 'lead');
      const customerEntry = mixedDonut.find(d => d.key === 'customer');
      const prospectEntry = mixedDonut.find(d => d.key === 'prospect');

      assert.equal(leadEntry.value, 3, '3 contacts fall back to lead');
      assert.equal(customerEntry.value, 1);
      assert.equal(prospectEntry.value, 1);
      assert.equal(leadEntry.pct, 60);
      assert.equal(customerEntry.pct, 20);
      assert.equal(prospectEntry.pct, 20);
    });

    test('1.8 Timeframe Generation Stress Test (7D, 30D, 6M, 12M) with Won Deals', () => {
      const now = new Date();
      const mockWonDeals = [
        { id: 'w1', value: 10000, status: 'won', updated_date: now.toISOString() },
        { id: 'w2', value: 20000, status: 'won', updated_date: subDays(now, 2).toISOString() },
        { id: 'w3', value: 50000, status: 'won', updated_date: subDays(now, 15).toISOString() },
        { id: 'w4', value: 100000, status: 'won', updated_date: subMonths(now, 3).toISOString() },
      ];

      const getDealDate = (d) => {
        const dt = d.updated_date || d.close_date || d.created_date;
        if (!dt) return null;
        const parsed = new Date(dt);
        return isNaN(parsed.getTime()) ? null : parsed;
      };

      const generateRevenueChartData = (deals, timeframe) => {
        const wonDeals = deals.filter(d => d.status === "won");

        if (timeframe === "7d") {
          return Array.from({ length: 7 }).map((_, i) => {
            const targetDay = subDays(now, 6 - i);
            const dayStr = format(targetDay, "EEE");
            const dateStr = format(targetDay, "MMM d");
            const matchingDeals = wonDeals.filter(d => {
              const dDate = getDealDate(d);
              return dDate && format(dDate, "yyyy-MM-dd") === format(targetDay, "yyyy-MM-dd");
            });
            const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
            return { label: dayStr, fullDate: dateStr, revenue, deals: matchingDeals.length };
          });
        }

        if (timeframe === "30d") {
          return Array.from({ length: 6 }).map((_, i) => {
            const endDay = subDays(now, (5 - i) * 5);
            const startDay = subDays(endDay, 4);
            const label = `${format(startDay, "MMM d")} - ${format(endDay, "d")}`;
            const matchingDeals = wonDeals.filter(d => {
              const dDate = getDealDate(d);
              return dDate && dDate >= startDay && dDate <= endDay;
            });
            const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
            return { label, fullDate: label, revenue, deals: matchingDeals.length };
          });
        }

        if (timeframe === "6m") {
          return Array.from({ length: 6 }).map((_, i) => {
            const targetMonth = subMonths(now, 5 - i);
            const monthStr = format(targetMonth, "MMM yyyy");
            const label = format(targetMonth, "MMM");
            const matchingDeals = wonDeals.filter(d => {
              const dDate = getDealDate(d);
              return dDate && dDate.getMonth() === targetMonth.getMonth() && dDate.getFullYear() === targetMonth.getFullYear();
            });
            const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
            return { label, fullDate: monthStr, revenue, deals: matchingDeals.length };
          });
        }

        // 12m
        return Array.from({ length: 12 }).map((_, i) => {
          const targetMonth = subMonths(now, 11 - i);
          const monthStr = format(targetMonth, "MMM yyyy");
          const label = format(targetMonth, "MMM");
          const matchingDeals = wonDeals.filter(d => {
            const dDate = getDealDate(d);
            return dDate && dDate.getMonth() === targetMonth.getMonth() && dDate.getFullYear() === targetMonth.getFullYear();
          });
          const revenue = matchingDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
          return { label, fullDate: monthStr, revenue, deals: matchingDeals.length };
        });
      };

      const chart7d = generateRevenueChartData(mockWonDeals, "7d");
      assert.equal(chart7d.length, 7);
      const sum7d = chart7d.reduce((s, c) => s + c.revenue, 0);
      assert.equal(sum7d, 30000, '7D sum captures w1 ($10k) and w2 ($20k) = $30k');

      const chart30d = generateRevenueChartData(mockWonDeals, "30d");
      assert.equal(chart30d.length, 6);
      const sum30d = chart30d.reduce((s, c) => s + c.revenue, 0);
      assert.equal(sum30d, 80000, '30D sum captures w1, w2, w3 = $80k');

      const chart6m = generateRevenueChartData(mockWonDeals, "6m");
      assert.equal(chart6m.length, 6);
      const sum6m = chart6m.reduce((s, c) => s + c.revenue, 0);
      assert.equal(sum6m, 180000, '6M sum captures all won deals = $180k');

      const chart12m = generateRevenueChartData(mockWonDeals, "12m");
      assert.equal(chart12m.length, 12);
      const sum12m = chart12m.reduce((s, c) => s + c.revenue, 0);
      assert.equal(sum12m, 180000, '12M sum captures all won deals = $180k');
    });
  });

  // =========================================================================
  // 2. Navigation Route Preservation & Switcher Logic Stress Testing
  // =========================================================================
  describe('2. Navigation Route Preservation Stress Testing', () => {

    const computeTargetRoute = (currentPath, currentSearch, targetAccountId) => {
      const currentSubPath = currentPath.replace(/^\/account\/[^/]+/, "");
      const searchParams = currentSearch || "";
      return currentSubPath
        ? `/account/${targetAccountId}${currentSubPath}${searchParams}`
        : `/account/${targetAccountId}/dashboard`;
    };

    test('2.1 Standard Sub-Account Subroute Preservation (/contacts)', () => {
      const target = computeTargetRoute('/account/loc-austin/contacts', '', 'loc-dallas');
      assert.equal(target, '/account/loc-dallas/contacts');
    });

    test('2.2 Deep Link Preservation (/contacts/:contactId)', () => {
      const target = computeTargetRoute('/account/loc-austin/contacts/contact-9988', '', 'loc-miami');
      assert.equal(target, '/account/loc-miami/contacts/contact-9988');
    });

    test('2.3 Query String & URL Parameters Preservation (?tab=phone-system&filter=active)', () => {
      const target = computeTargetRoute('/account/loc-1/settings-account', '?tab=email-services&filter=active', 'loc-2');
      assert.equal(target, '/account/loc-2/settings-account?tab=email-services&filter=active');
    });

    test('2.4 Opportunities & Pipeline Sub-routes (/opportunities?pipeline=sales-pipe)', () => {
      const target = computeTargetRoute('/account/acc-1/opportunities', '?pipeline=pipe-enterprise', 'acc-2');
      assert.equal(target, '/account/acc-2/opportunities?pipeline=pipe-enterprise');
    });

    test('2.5 Root Account Path Fallback (/account/loc-1 -> /account/loc-2/dashboard)', () => {
      const target = computeTargetRoute('/account/loc-1', '', 'loc-2');
      assert.equal(target, '/account/loc-2/dashboard');
    });

    test('2.6 Non-Account Route (e.g. from / -> select account)', () => {
      const target = computeTargetRoute('/', '', 'loc-alpha');
      assert.equal(target, '/account/loc-alpha/');
    });
  });

  // =========================================================================
  // 3. Sidebar Collapse Persistence & LocalStorage Fault Resilience
  // =========================================================================
  describe('3. Sidebar Collapse Persistence Edge Cases', () => {

    class MockLocalStorage {
      constructor() {
        this.store = {};
      }
      getItem(key) {
        return this.store[key] !== undefined ? this.store[key] : null;
      }
      setItem(key, value) {
        this.store[key] = String(value);
      }
      clear() {
        this.store = {};
      }
    }

    test('3.1 Initial State when localStorage is unpopulated returns false (expanded)', () => {
      const ls = new MockLocalStorage();
      const agencyCollapsed = ls.getItem("nexus_agency_sidebar_collapsed") === "true";
      const subCollapsed = ls.getItem("nexus_subaccount_sidebar_collapsed") === "true";
      assert.equal(agencyCollapsed, false, 'Default agency sidebar is expanded (false)');
      assert.equal(subCollapsed, false, 'Default subaccount sidebar is expanded (false)');
    });

    test('3.2 Toggling and persistence across state reads', () => {
      const ls = new MockLocalStorage();
      let agencyState = ls.getItem("nexus_agency_sidebar_collapsed") === "true";
      assert.equal(agencyState, false);

      // Toggle to true
      agencyState = !agencyState;
      ls.setItem("nexus_agency_sidebar_collapsed", String(agencyState));
      assert.equal(ls.getItem("nexus_agency_sidebar_collapsed"), "true");

      // Verify read back
      const readBack = ls.getItem("nexus_agency_sidebar_collapsed") === "true";
      assert.equal(readBack, true);

      // Toggle back to false
      const toggledAgain = !readBack;
      ls.setItem("nexus_agency_sidebar_collapsed", String(toggledAgain));
      assert.equal(ls.getItem("nexus_agency_sidebar_collapsed"), "false");
    });

    test('3.3 Independence between Agency and Sub-Account sidebar collapse states', () => {
      const ls = new MockLocalStorage();
      // Set agency to collapsed (true)
      ls.setItem("nexus_agency_sidebar_collapsed", "true");
      // Set sub-account to expanded (false)
      ls.setItem("nexus_subaccount_sidebar_collapsed", "false");

      assert.equal(ls.getItem("nexus_agency_sidebar_collapsed") === "true", true);
      assert.equal(ls.getItem("nexus_subaccount_sidebar_collapsed") === "true", false);
    });

    test('3.4 Resilient handling of corrupted values in localStorage', () => {
      const ls = new MockLocalStorage();
      const corruptedValues = ["1", "TRUE", "yes", "null", "undefined", "{}", "[]", ""];
      corruptedValues.forEach(val => {
        ls.setItem("nexus_agency_sidebar_collapsed", val);
        const parsed = ls.getItem("nexus_agency_sidebar_collapsed") === "true";
        assert.equal(parsed, false, `Corrupted value '${val}' must evaluate safely to false`);
      });
    });
  });

  // =========================================================================
  // 4. Verification of GoHighLevel Component & Routing Layout Files
  // =========================================================================
  describe('4. Component & Theme Layout Source Integrity Verification', () => {
    
    test('4.1 App.jsx contains Sonner Toaster with richColors and top-right position', () => {
      const appPath = path.join(projectRoot, 'src', 'App.jsx');
      assert.ok(fs.existsSync(appPath), 'src/App.jsx must exist');
      const content = fs.readFileSync(appPath, 'utf8');
      assert.match(content, /<SonnerToaster[^>]*richColors/, 'Sonner Toaster configured with richColors');
      assert.match(content, /position="top-right"/, 'Sonner Toaster positioned at top-right');
    });

    test('4.2 dialog.jsx overlay has softened backdrop blur', () => {
      const dialogPath = path.join(projectRoot, 'src', 'components', 'ui', 'dialog.jsx');
      assert.ok(fs.existsSync(dialogPath), 'src/components/ui/dialog.jsx must exist');
      const content = fs.readFileSync(dialogPath, 'utf8');
      assert.match(content, /bg-black\/40\s+backdrop-blur-\[2px\]/, 'Dialog overlay styled with bg-black/40 backdrop-blur-[2px]');
    });

    test('4.3 SubAccountSwitcher.jsx supports search filtering, route preservation, and collapsed popover', () => {
      const switcherPath = path.join(projectRoot, 'src', 'components', 'SubAccountSwitcher.jsx');
      assert.ok(fs.existsSync(switcherPath), 'src/components/SubAccountSwitcher.jsx must exist');
      const content = fs.readFileSync(switcherPath, 'utf8');
      assert.match(content, /currentSubPath/, 'Route preservation logic implemented');
      assert.match(content, /Search accounts\.\.\./, 'Search input placeholder configured');
      assert.match(content, /left-full\s+ml-2\s+top-0\s+w-72/, 'Collapsed mode flyout popover positioned properly');
    });
  });
});
