TASK: The sign-in code race test does not reliably catch a missing row lock
OBJECTIVE: Make server/test/sign-in-code-race.test fail every time the `FOR UPDATE` lock in redeemCode is removed.
OWNER: security-engineer
INPUTS: server/src/admin/signIn.js redeemCode (SELECT ... FOR UPDATE); server/test/sign-in-code-race.test.js;
  docs/team/reports/qa-verify-20261206.md (item 5).
DEPENDENCIES: none
EXPECTED OUTPUT: a race test that is deterministic (e.g. hold the first transaction open with a hook/pg_sleep, or fire
  enough parallel guesses with a barrier) and fails on the code without the lock in 10 runs out of 10.
ACCEPTANCE CRITERIA:
- With `FOR UPDATE` removed, the test fails in 10/10 runs (QA saw 1/3 today).
- With the lock, it passes in 10/10 runs and stays under 10 s.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: QA mutation check 2026-12-06: `FOR UPDATE` removed from redeemCode, sign-in-code-race.test failed 1 of 3 runs.
  The deployed code has the lock (release 20261206-1700) and the 5-try lock works end to end
  (tests/integration/sign-in-vps.integration.mjs, branch qa/page-tests-round3).
