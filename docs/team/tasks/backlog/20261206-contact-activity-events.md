TASK: Contact Activity timeline lacks "Contact created" and "Tag added" entries
OBJECTIVE: Activity tab records contact creation and tag changes, like GoHighLevel.
OWNER: backend-developer
INPUTS: docs/vps/QA_REPORT.md (B8); contacts create/update routes; activity feed query.
DEPENDENCIES: none
EXPECTED OUTPUT: activity rows written on create and on tag add/remove; server test.
ACCEPTANCE CRITERIA:
- Create contact with tag "x": Activity shows "Contact created" and "Tag added: x".
- Remove tag: "Tag removed: x".
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Checked: Testing 2026-12-06, new contact with tag; Activity showed only the note and task added afterwards.
