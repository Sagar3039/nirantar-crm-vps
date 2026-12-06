TASK: Add custom value dialog: Name and Value fields are grey (look disabled)
OBJECTIVE: The dialog's fields use the same field style as the Folder select and the rest of the app.
OWNER: ui-ux-designer
INPUTS: src/components/settings/CustomValuesManager.jsx (Name / Value inputs around line 499: no background class, so
  they fall back to rgb(59, 59, 59); the Folder select has bg-surface-1).
DEPENDENCIES: none
EXPECTED OUTPUT: kit field classes on both inputs; check the Edit dialog and Custom Fields dialogs for the same.
ACCEPTANCE CRITERIA:
- Name, Value and Folder have the same background and border in dark and light themes.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Production, Testing, 2026-12-07: computed background Name/Value rgb(59, 59, 59), Folder rgb(14, 16, 16).
  The dialog works (value added and deleted).
