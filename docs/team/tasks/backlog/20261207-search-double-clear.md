TASK: Search boxes show two clear buttons (Chrome's own "x" and the app's "Clear search")
OBJECTIVE: One clear button in every search box.
OWNER: ui-ux-designer
INPUTS: 26 files use `<input type="search">`; only kit.jsx SearchInput, InboxList and NavSearchBar hide Chrome's
  `::-webkit-search-cancel-button`. Example: Contacts list search (src/components/contacts/ContactsTab.jsx), also
  CustomValuesManager, CustomFieldsManager, TagsManager, Team, SubAccountStaffManager.
DEPENDENCIES: none
EXPECTED OUTPUT: one global rule in src/index.css (`input[type="search"]::-webkit-search-cancel-button { display: none; }`)
  or the screens moved to kit SearchInput; a test that the rule exists.
ACCEPTANCE CRITERIA:
- Contacts search with text: one "x" (the app's "Clear search", with its aria-label).
- Same on Settings > Custom Values, Custom Fields, Tags, Team.
STATUS: Backlog
BLOCKERS: none
EVIDENCE: Production, Testing, 2026-12-07, Chrome: Contacts search "QAverify" shows two "x" icons side by side; the input
  is type=search without the `[&::-webkit-search-cancel-button]:hidden` class kit.jsx uses.
