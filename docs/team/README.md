# Inasuitcase CRM dev team (Claude Code agents)

A small software company made of Claude Code agents. The owner talks to the **CTO**; the CTO plans, delegates to
specialists, reviews their evidence, merges and (with the owner's OK) releases.

```
OWNER
  |
CTO / orchestrator            .claude/agents/cto.md            (main thread: claude --agent cto)
  +-- product-manager         requirements, PRDs, acceptance criteria
  +-- ui-ux-designer          flows, layouts, design system, accessibility
  +-- frontend-developer      src/ (React), page tests
  +-- backend-developer       server/ (Fastify, Postgres), server tests
  +-- qa-engineer             independent verification, regression tests
  +-- security-engineer       security reviews and fixes
  +-- devops-engineer         CI, release gate, VPS, monitoring, backups
```

## Start
- In a terminal in this repo: `claude --agent cto`, then describe the feature or idea.
- In any session: "use the qa-engineer agent to verify ..." runs one specialist.
- Skills: `/plan-project <idea>`, `/review-change <branch>`, `/run-tests`, `/release` (release is owner-triggered only).

## Workflow
| Phase | Who | Output |
|---|---|---|
| 1 Requirements | product-manager; CTO approves | `docs/team/requirements/<topic>.md` |
| 2 Architecture | backend + frontend proposals, ui-ux-designer flows, security-engineer risk review | `docs/team/decisions/NNNN-<topic>.md` |
| 3 Build | frontend-developer, backend-developer (parallel only when files do not overlap) | branches `frontend/*`, `backend/*` with green CI |
| 4 QA | qa-engineer + security-engineer; developers fix; QA re-verifies | `docs/team/reports/qa-*.md`, `security-*.md` |
| 5 Release | devops-engineer prepares; CTO checks; **owner approves**; CTO runs `/release` | live release + verification |
| 6 Report | CTO | `docs/team/reports/<date>-<topic>.md` from `templates/final-report.md` |

Small changes skip phases: the CTO does a few-file fix itself, or sends it to one developer + QA.

## Files
| Path | What |
|---|---|
| `.claude/agents/*.md` | the 8 role definitions (tools, model, instructions) |
| `.claude/rules/*.md` | shared rules: communication + task format, security (always loaded); coding, testing (loaded for code files) |
| `.claude/skills/*/SKILL.md` | plan-project, review-change, run-tests, release |
| `.claude/settings.json` | team permissions: production release, force-push and secrets reads need approval |
| `docs/team/tasks/{backlog,active,completed}/` | task hand-off files (format in `.claude/rules/communication-rules.md`) |
| `docs/team/requirements/`, `decisions/`, `reports/` | PRDs, ADRs, QA/security/final reports |
| `docs/team/templates/` | prd, adr, final report |
| `CLAUDE.md` | project facts every agent reads |
| `docs/vps/*.md` | existing architecture, runbooks and module docs (`DESIGN.md` is the architecture) |

## Human control
Agents work autonomously on code, tests and docs. They must ask the owner before: production release, deleting
data/files/backups, DNS or cloud-account changes, firewall/SSH changes, anything paid. They never handle secrets and
never bypass a safety restriction.

## Keeping the agent count small
Subagents run only while their task runs. For long parallel work the desktop app can run roles as separate sessions
(one per role at most, each in its own clone `C:\tmp\vps-<role>`); the CTO session merges and releases. Current
mapping of the running sessions to roles is kept by the CTO in its status report, not in git.
