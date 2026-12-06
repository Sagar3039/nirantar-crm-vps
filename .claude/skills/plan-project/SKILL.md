---
name: plan-project
description: Turn an owner request or software idea into a phased plan with task files for the dev team (requirements, architecture, build, QA, release). Use when the CTO starts a new feature or project.
argument-hint: "<idea or feature request>"
---

Plan the request: $ARGUMENTS

1. Check what exists: grep the code and `docs/vps/ROADMAP_STATUS.md`; note what is already built.
2. Size it. A change of a few files: one task, no PRD. Bigger: continue.
3. Create `docs/team/tasks/active/<yyyymmdd>-<topic>-requirements.md` for **product-manager** (PRD from `docs/team/templates/prd.md`).
4. After the PRD is approved, create one task per piece of work, each in the task format from `.claude/rules/communication-rules.md`:
   - backend (`server/`), frontend (`src/`), UX spec if the screen is new or changes layout;
   - security review task for anything touching auth, permissions, payments, uploads, webhooks or personal data;
   - QA task with the acceptance criteria copied from the PRD;
   - devops task only if CI, env vars, migrations on large tables or infra change.
5. Mark dependencies (e.g. frontend depends on the API interface; QA depends on both) and which tasks can run in parallel (no shared files).
6. Write the interface between backend and frontend into both tasks: method, path, request, response, errors.
7. Output a short plan: tasks, owners, order, risks, what needs the owner's decision.
