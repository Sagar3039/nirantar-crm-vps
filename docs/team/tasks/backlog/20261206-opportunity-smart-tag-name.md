TASK: Opportunity smart tag "New Lead" is confused with the stage "New Lead"; trigger search matches inside words
OBJECTIVE: Card labels and search read unambiguously.
OWNER: ui-ux-designer
INPUTS: docs/vps/QA_REPORT.md (B9); OpportunityCard.jsx (~line 362, smart tag for deals created <= 3 days); workflow trigger picker search.
DEPENDENCIES: none
EXPECTED OUTPUT: new label (e.g. "New") or GHL-matching wording; trigger search matches word starts.
ACCEPTANCE CRITERIA:
- A deal moved to stage "Contacted" no longer shows a tag reading "New Lead".
- Trigger search "tag" lists tag triggers, not "Pipeline stage changed" or "Instagram".
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Checked: Testing 2026-12-06 card in stage 2 still tagged "New Lead"; trigger search "tag" listed stage and Instagram triggers.
