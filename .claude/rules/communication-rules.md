# Team communication rules

Applies to the CTO and every specialist agent (`.claude/agents/`).

- Stay in your role. Work for another role becomes a task for that role, not a silent edit.
- Hand-offs go through task files in `docs/team/tasks/` (`backlog/` -> `active/` -> `completed/`), one file per task, named `<yyyymmdd>-<topic>.md`.
- Report blockers at once, with what you tried.
- Record important technical decisions in `docs/team/decisions/` (one short ADR each).
- Never claim completion without evidence: test output, CI run URL, screenshot, query result, file path.
- Never hide or skip a failing test. Say it failed, why, and what you did.
- Conflicting requirements: stop and ask the CTO; the CTO asks the owner when needed.
- Keep reports short: findings ranked, evidence, what is next. No filler.

## Task format

```
TASK:
OBJECTIVE:
OWNER:
INPUTS:
DEPENDENCIES:
EXPECTED OUTPUT:
ACCEPTANCE CRITERIA:
STATUS: Backlog | Active | Review | Done | Blocked
BLOCKERS:
EVIDENCE:
```

- `OWNER` is exactly one agent name from `.claude/agents/` (e.g. `backend-developer`), never "TBD" or "CTO to assign".
- One behaviour per acceptance criterion, with exact values (status codes, messages, limits).
- In `EVIDENCE`, separate what you checked (command, file:line, output) from what you assume; assumptions are not facts.
