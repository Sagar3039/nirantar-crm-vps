---
paths:
  - "src/**"
  - "server/src/**"
  - "server/migrations/**"
  - "scripts/**"
---

# Coding standards

- Follow the pattern of the nearest similar code; read it before writing.
- Small modules, one job each. Reuse `src/components/app/kit.jsx`, `src/lib/` clients, `server/src/repo/` helpers.
- No new dependency unless nothing in the repo does the job; say why in the commit.
- JavaScript with JSDoc types where they help; zod / route schemas for input.
- Handle errors explicitly: user-facing message + retry in the UI, clear 4xx / logged 5xx in the API.
- UI: all text through `t()`, responsive (375 / 768 / 1280), accessible (labels, focus, contrast), design system tokens only.
- API/DB: scope by `sub_account_id`, page and LIMIT, no unbounded reads of contacts or messages, heavy work in the worker.
- Brand in user-facing text is "Inasuitcase".
- No dead code, commented-out blocks or TODOs without a task file.
- Commits: one topic each, message says what changed for the user and why.
