TASK: Opportunities board hides stage columns when a pipeline has no open deals
OBJECTIVE: Board shows every stage column, empty, like GoHighLevel, so users can add a deal into a stage.
OWNER: frontend-developer
INPUTS: docs/vps/QA_REPORT.md (B6); src/pages Opportunities board view.
DEPENDENCIES: none
EXPECTED OUTPUT: empty columns with stage names and 0 count; "No Matching Opportunities" only when a search/filter is active; page test.
ACCEPTANCE CRITERIA:
- Pipeline with 5 stages and 0 deals, no filter: 5 columns render, each "0".
- With a search that matches nothing: the no-match message shows.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Checked: Testing sub-account 2026-12-06, pipeline with no open deals shows "No Matching Opportunities" and no columns.
