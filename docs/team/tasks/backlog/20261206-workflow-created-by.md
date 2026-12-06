TASK: Workflow list says "Created By: Former team member" for agency/platform admins
OBJECTIVE: Show the creator's name when the creator is an agency or platform admin not on the sub-account team.
OWNER: frontend-developer
INPUTS: docs/vps/QA_REPORT.md (B7); workflowListModel.ownerName.
DEPENDENCIES: may need the API to return creator name with the workflow (backend-developer) if the client cannot resolve agency users.
EXPECTED OUTPUT: name resolved from agency users too; "Former team member" only for deleted users; test.
ACCEPTANCE CRITERIA:
- Workflow created by an agency admin who is not in the sub-account team: Created By shows that admin's name.
- Creator uid not found anywhere: "Former team member".
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Checked: Testing 2026-12-06, workflow created a minute earlier by the platform admin listed "Former team member".
