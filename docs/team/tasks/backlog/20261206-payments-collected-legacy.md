TASK: Payments "Collected" total ignores legacy payments shown in Transactions
OBJECTIVE: The Collected figure equals the succeeded payments listed on the same page.
OWNER: backend-developer
INPUTS: docs/vps/QA_REPORT.md (B5); server/src/payments/service.js stats() (~line 877, counts pay_transactions only); src/pages AccountPayments TransactionsTab (~line 374, also lists scopedList("Payment") legacy records).
DEPENDENCIES: none
EXPECTED OUTPUT: stats include succeeded legacy Payment records (or the list and the total use one source); server test.
ACCEPTANCE CRITERIA:
- Sub-account with one succeeded legacy Payment of 1000.00 and no pay_transactions: Collected shows 1,000.00.
- No double counting when a payment exists in both stores.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Checked: Testing sub-account, Payments > Transactions 2026-12-06 lists "Service Payment" ₹1,000.00 Succeeded; Collected card ₹0.00.
