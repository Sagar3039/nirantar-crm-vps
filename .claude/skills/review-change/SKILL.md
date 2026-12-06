---
name: review-change
description: Team review of a branch or diff before merge for the Inasuitcase CRM - correctness, tenancy/authz, tests, i18n, design system, migrations. Use when the CTO or a specialist needs a pre-merge review of a `<role>/<topic>` branch.
argument-hint: "<branch or commit range, default: origin/main...HEAD>"
context: fork
agent: Explore
---

Review the change `$ARGUMENTS` (if empty: `origin/main...HEAD`). Read `git diff` and the files around each hunk.

Check and report only real problems, each as `path:line - severity (blocker|major|minor) - problem - fix`:
1. Correctness: logic errors, unhandled errors, race conditions, wrong defaults.
2. Tenancy and authz: every new route/job scoped to agency/sub-account; public routes allow-listed with a reason.
3. Data: SQL parameterised, queries paged and scoped, migrations safe on large tables and forward-only.
4. Tests: a test for each fix and acceptance criterion, registered in its runner; no weakened assertions.
5. UI: kit components, `t()` for text, states (loading/empty/error/no-permission), responsive, accessible.
6. Secrets or personal data in code, logs, fixtures or commit messages.
7. Brand: "Inasuitcase" in user-facing text.

End with: verdict (merge / fix first), and the CI status for the head commit if `deploy/vps/ci-gate.sh` was run.
