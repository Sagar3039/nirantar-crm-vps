TASK: One sub-account shows two currencies (Payments in INR, Opportunities in USD)
OBJECTIVE: Decide which saved field is the sub-account's currency and use it everywhere.
OWNER: product-manager
INPUTS: sub-account Testing has `currency: "INR"` and `business_currency: "USD"`; src/lib/localeDefaults.js
  currencyForAccount prefers business_currency (Opportunities board, deal values), Payments shows the payments currency.
DEPENDENCIES: frontend-developer / backend-developer for the change once decided.
EXPECTED OUTPUT: a decision (GHL: one business currency in Business Profile) and a task to align the screens; Business
  Profile shows the one that wins.
ACCEPTANCE CRITERIA:
- A sub-account shows the same currency on Payments, Opportunities and Reporting.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Production, Testing, 2026-12-07: Opportunities totals "$1,500" for a test deal; Payments "₹0.00 Collected",
  transactions in ₹. DB: sub_accounts Testing currency INR, business_currency USD.
