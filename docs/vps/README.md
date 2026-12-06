# Engineering docs (VPS)

Current docs for the app as it runs on the VPS. Start with [deploy/vps/README.md](../../deploy/vps/README.md) for the box itself.

## Operations
* [RECOVERY_RUNBOOK.md](RECOVERY_RUNBOOK.md): Recovery runbook
* [RELEASE_GATE.md](RELEASE_GATE.md): Release gate, regression guards and the production watchdog
* [CUTOVER.md](CUTOVER.md): Cutover runbook: one sub-account from Firebase to the VPS
* [DB_SAFETY.md](DB_SAFETY.md): Database safety and tenant isolation
* [LOAD_TEST.md](LOAD_TEST.md): Load test on staging (2026-11-29)
* [DECISIONS.md](DECISIONS.md): Decisions (2026-11-29)
* [ROADMAP_STATUS.md](ROADMAP_STATUS.md): VPS migration: roadmap status
* [SECURITY.md](SECURITY.md): VPS API security review (2026-11-29, branch `readiness`)

## Features
* [ADMIN.md](ADMIN.md): Admin modules on the VPS: tenancy writes, audit log, bell, reporting
* [AI_ASSIST.md](AI_ASSIST.md): AI assist across the CRM
* [APPS.md](APPS.md): Apps modules on the VPS: documents & contracts, reputation, live chat, AI agents
* [AUTH_ADMIN.md](AUTH_ADMIN.md): Firebase zero: tenancy, users, admin (branch firebase-zero-tenancy)
* [AUTH_STORAGE.md](AUTH_STORAGE.md): Auth users and Storage files: Firebase -> VPS
* [BILLING.md](BILLING.md): Billing and payments on the VPS
* [CALENDARS.md](CALENDARS.md): Calendars and bookings on the VPS (phase 6)
* [CONTACT_LOCATION.md](CONTACT_LOCATION.md): Contact country / time zone and additional emails / phones
* [CONVERSATIONS.md](CONVERSATIONS.md): Conversations, SMS and voice on the VPS (phase 3)
* [DESIGN.md](DESIGN.md): Nirantar CRM on the VPS: design
* [FILTERS_CUSTOM_FIELDS.md](FILTERS_CUSTOM_FIELDS.md): Contact filters, smart lists and custom fields (VPS)
* [FIREBASE_ZERO.md](FIREBASE_ZERO.md): Firebase-zero: callables, Storage, push, inbound e-mail, URLs and webhooks
* [FIRESTORE_LEFTOVERS.md](FIRESTORE_LEFTOVERS.md): Firestore access from the web app, for sub-accounts on the VPS
* [HELP_CENTER.md](HELP_CENTER.md): Help center and support assistant (master plan Phase 5)
* [I18N.md](I18N.md): Interface languages (i18n)
* [I18N_AUDIT.md](I18N_AUDIT.md): Interface languages: string audit
* [I18N_GLOSSARY_ES.md](I18N_GLOSSARY_ES.md): Spanish (es) terminology for the CRM interface
* [INVENTORY.md](INVENTORY.md): Firestore data inventory (nirantarcrm)
* [LAST_ACTIVITY.md](LAST_ACTIVITY.md): Contact "Last activity"
* [MESSAGING_GAPS.md](MESSAGING_GAPS.md): Messaging parity gaps closed on the VPS
* [META.md](META.md): WhatsApp Cloud API, Facebook / Instagram messages and the Social Planner on the VPS
* [PARITY_BULK.md](PARITY_BULK.md): Bulk messaging parity (SMS, email, WhatsApp) — VPS vs GoHighLevel
* [PARITY_CONTACTS.md](PARITY_CONTACTS.md): Contacts parity with HighLevel (VPS)
* [PARITY_CONVERSATIONS.md](PARITY_CONVERSATIONS.md): Conversations: parity with GoHighLevel
* [PARITY_CRM.md](PARITY_CRM.md): CRM basics: GHL parity on the VPS
* [PHONE_SYSTEM.md](PHONE_SYSTEM.md): Phone System: Firebase vs VPS, and GoHighLevel parity (2026-11-29, branch `phone-system`)
* [PLATFORM_EVENTS.md](PLATFORM_EVENTS.md): Platform events, System Workflows and Broadcasts (Phase 2)
* [SITES.md](SITES.md): Sites, funnels and memberships on the VPS
* [SUPPORT_DESK.md](SUPPORT_DESK.md): Support desk (master plan Phase 3)
* [TAGS_FROM_COLUMNS.md](TAGS_FROM_COLUMNS.md): Tags from columns and fields
