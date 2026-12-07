> **Archived report.** A point-in-time note from the Firebase era, kept for history. It does not describe the current VPS app. Current test guide: [docs/TESTING.md](../TESTING.md).

# E2E Test Infra: GoHighLevel Marketing Hub Replication

## Test Philosophy
- Opaque-box, requirement-driven, derived directly from `ORIGINAL_REQUEST.md`.
- Methodology: Category-Partition + Boundary Value Analysis + Pairwise Combinatorial + Real-World Workload Testing.
- Zero external network dependencies, deterministic execution in Node.js test runner.

## Feature Inventory & Test Coverage Matrix
| # | Feature | Source (requirement) | Tier 1 (Coverage) | Tier 2 (Boundary) | Tier 3 (Pairwise) | Tier 4 (Workload) |
|---|---------|---------------------|:-----------------:|:-----------------:|:-----------------:|:-----------------:|
| 1 | 9 Top-Level Navigation Tabs | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 2 | URL Query Parameter Sync & Aliases | ORIGINAL_REQUEST §R1 | 5 | 5 | ✓ | ✓ |
| 3 | Email Sub-Pills (Stats/Campaigns/Templates) | ORIGINAL_REQUEST §R2 | 5 | 5 | ✓ | ✓ |
| 4 | Sample Data Banner & Interactive Toggle | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 5 | Engagement Funnel Aggregation (100/38/11/1) | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 6 | 4 Performance KPI Cards & Info Tooltips | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 7 | Metric Trend Analysis Chart Engine | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 8 | Top Performing Emails Numbers Toggle | ORIGINAL_REQUEST §R3 | 5 | 5 | ✓ | ✓ |
| 9 | Campaign & Template Multi-Tenant Isolation | ORIGINAL_REQUEST §R4 | 5 | 5 | ✓ | ✓ |

## Test Architecture
- **Test runner**: `tests/run-tests.js` invoking Node.js native test runner (`node --test`).
- **Marketing Suite**: `tests/ghl-marketing-hub.test.js`.
- **Pass/Fail Semantics**: All suites and tests must pass with 0 unhandled rejections, 0 assertion failures, and exit code 0.
- **Backend Runner**: `npm run test:functions` (or `npm test` in `functions/`).
- **Page-level tests** (jsdom, real `<App/>`): `npm run test:pages` - sidebar on every route, read/unread, crash panels.
- **Security rules**: `tests/firestore-rules-static.test.js` (part of `npm test`, no emulator) audits `firestore.rules` for the mistakes that caused past holes; `npm run test:rules` runs the REAL rules against the Firestore emulator (`tests/rules/firestore.rules.test.mjs`, needs Java 11+). Deploy rule changes with `firebase deploy --only firestore:rules`.
- **Everything CI runs**: `npm run test:all` (lint, unit, page, backend, build). CI: `.github/workflows/ci.yml`.
- **Build Engine**: `npm run build` in root (Vite 6 production build).

## Real-World Application Scenarios (Tier 4)
| # | Scenario | Features Exercised | Complexity |
|---|----------|--------------------|------------|
| 1 | Full marketing navigation walkthrough across all 9 tabs with URL validation | F1, F2 | Medium |
| 2 | Email marketing lifecycle: Statistics -> Sample toggle -> Create Campaign CTA transition -> Campaigns view | F3, F4, F8 | High |
| 3 | Funnel drop-off and conversion rate calculation under varying campaign loads | F5, F6 | High |
| 4 | Time-series trend analysis metric switching and headline recalculation | F7 | Medium |
| 5 | Multi-tenant sub-account campaign isolation and template merge tag preservation | F8, F9 | High |

## Coverage Thresholds
- Tier 1: ≥5 test cases per feature (45 tests)
- Tier 2: ≥5 boundary/corner test cases per feature (45 tests)
- Tier 3: pairwise coverage of major feature interactions
- Tier 4: ≥5 realistic application scenarios
- Total Target in `tests/ghl-marketing-hub.test.js`: > 40 tests across 8 suites, bringing total tests in `tests/run-tests.js` to > 178 tests.
