TASK: Workflow trigger / action search matches inside words and descriptions
OBJECTIVE: Typing "tag" lists the tag triggers, not every trigger whose description contains "stage" or "Instagram".
OWNER: frontend-developer
INPUTS: src/components/automation/panels.jsx line ~55 (`label.includes(needle) || desc.includes(needle)`).
DEPENDENCIES: none
EXPECTED OUTPUT: match on word starts in the label first (GHL), descriptions only as a fallback when the label gives
  nothing; unit test.
ACCEPTANCE CRITERIA:
- "tag" lists Contact tag added / Contact tag removed (and Contact changed, whose label/desc says tag at a word start),
  not Pipeline stage changed, Stale opportunity, Customer replied, Facebook lead form submitted.
- "form" still lists the form triggers.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Production, Testing, 2026-12-07: builder > Add new trigger > "tag" lists Pipeline stage changed, Opportunity
  changed, Stale opportunity, Customer replied, Facebook lead form submitted. Noted in round 1 (QA_REPORT "For other
  agents"), not filed then.
