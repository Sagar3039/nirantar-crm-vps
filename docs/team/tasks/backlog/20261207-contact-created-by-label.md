TASK: Contacts created by an inbound SMS, the API or a workflow say "Created by CSV import"
OBJECTIVE: The contact panel footer names the real origin; "CSV import" only for imported contacts.
OWNER: frontend-developer
INPUTS: src/components/contacts/ContactDetailsPanel.jsx `createdBy` (the last fallback treats a contact with no
  created_by_id / created_by_name / created_by_email as imported); the VPS contact doc has `created_by` (uid),
  `created_source`, `source`, `updated_by_source`, not created_by_id / created_by_name.
DEPENDENCIES: optional, backend-developer: set `created_source` ("sms", "api", "workflow", ...) where the server creates
  contacts without one (conversations inbound, public API).
EXPECTED OUTPUT: "Created by CSV import" only when created_source = "import" (or import fields are present); otherwise the
  creator's name from `created_by`, or the source ("Inbound SMS", "API"); unknown -> no "Created by" claim; unit test.
ACCEPTANCE CRITERIA:
- A contact created by an inbound SMS (source "SMS", created_source null) does not say "CSV import".
- An imported contact still says "Created by CSV import" (with the file name when known).
- A contact added with Add Contact shows the person who added it.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Production, Testing, 2026-12-07: contact 1nNuTVi2k4pWKWYCHTDw (created by an inbound SMS, source "SMS",
  created_source NULL) shows "Created by CSV import · Created on Dec 3, 2026". 4 of the 5 Testing contacts with no
  created_source are inbound-SMS contacts.
