# Conversations: parity with GoHighLevel

Status 2026-12-03, branch `conversations-ux`. This is a checklist of GoHighLevel's Conversations features, each with
what this CRM has, its status and the test that proves it. The GHL behaviour comes from:

- the owner's own GHL account (Conversations, Team inbox), checked live by the coordinator;
- [Overview of Conversation Filters](https://help.gohighlevel.com/support/solutions/articles/48001222121-overview-of-conversation-filters);
- [Getting Started with the Conversations Tab](https://help.gohighlevel.com/support/solutions/articles/155000006610-getting-started-with-the-conversations-tab);
- [How to mark a conversation as read](https://help.gohighlevel.com/support/solutions/articles/48000980858-how-to-mark-a-conversation-as-read).

**Status values**

- **Done**: it works end to end and a test proves it.
- **Partial**: it works, but with the limit named in the row.
- **Gap**: not built yet.

**Where the tests live**

| Short name | File |
| --- | --- |
| Page tests (UX) | `tests/integration/conversations-ux.integration.mjs` |
| Read-state page tests | `tests/integration/conversations-read.integration.mjs` |
| Large-account page tests | `tests/integration/conversations-large.integration.mjs` |
| Phone layout | `tests/integration/conversations-phone.integration.mjs` (a real Chromium browser) |
| Server tests | `server/test/conversations.test.js` (a real PostgreSQL; Twilio is faked) |
| Unit tests | `tests/*.test.js` |

## Inbox structure

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| Tabs Unread, All, Recent, Starred, in that order. Opens on Unread. `?tab=` links | `InboxList` tabs. `lib/conversationInboxTab.js`. The last tab picked is kept for the browser session | Done | UX page 5.1 to 5.12; `conversation-inbox-ux.test.js` |
| Unread count badge on the tab and in the browser title | Unread tab count, "(3) Conversations" | Done | Read-state page S1, S4, S6 |
| "Select all" under the tabs | Select All checkbox plus the bulk bar | Done | Read-state page S10 (bulk); `conversation-bulk.test.js` |
| Team inbox and My inbox | Left rail: "All Messages" and "Assigned to Me" (also "Unassigned", "Awaiting Reply", "Internal Notes") | Done | UX page P.3, P.4 |
| Sort | Latest, Oldest, Unread first | Done | `InboxList` sort select |
| Search | Name, phone, email, company and message text. In large accounts, a server contact search | Done | Read-state page S6; large-account page tests |
| Filters drawer: Filter Type, Is / Is not, Value, AND / OR, Clear, Cancel / Apply | `ConversationFiltersDrawer`, chips with their own x, "Clear all" | Done | UX page 6.1 to 6.21; `conversation-inbox-ux.test.js` |
| Filter: Assigned (including the logged-in user) | Assigned: Me, Unassigned, or a team member | Done | UX page 6.11 to 6.13; server "assigned …" |
| Filter: Tag | Tag is / is not (case-insensitive) | Done | UX page 6.5; server "tag is / is not" |
| Filter: Last Message Channel or Direction | Both are there | Done | UX page 6.8; server "last message channel / direction" |
| Filter: Mention | Mention is: Me or a team member (see @mentions below) | Done | UX page M.5; server "@mentions" |
| Filter: Follower | Not offered: contact followers are not a server column yet | Gap | — |
| Filter: Last Outbound Message Type (manual or automated) | Not offered: the conversations summary does not keep it | Gap | — |
| Filter: SLA | No SLA timers in this CRM | Gap | — |
| Contact filters the owner asked for | Contact Type, Source, DND, Contact Created, Last Message Date | Done | UX page 6.14 to 6.16; server tests |
| Every list is paged and filtered on the server | `GET /conversations?filters=` uses keyset pages of 200 and "Load more matching conversations" | Done | Server "paging keeps the filter"; UX page 6.18 to 6.21 |
| Saved filter views | Filters last for the session only | Gap | — |

## Thread actions

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| Mark read / unread (envelope icon). Opening a conversation does not read it | Header button, row button, bulk bar, Shift+I / Shift+U, and "mark read when I open them" in Settings | Done | Read-state page S1 to S10, S20, S21 |
| The same control on the contact page's conversation | `hooks/useContactConversationRead.js` | Done | UX page 7.1 to 7.11 |
| Star | Star in the header and the row. Personal, shared across devices | Done | Server "stars are personal"; UX page C.4 |
| Assign | Owner in the Contact Details panel, plus bulk "Assign Staff" | Done | UX page B.1 (bulk Assign Staff saves the owner); UX page P.1 |
| Follow | Followers in the Contact Details panel | Partial: no inbox filter by follower | UX page P.1 |
| Delete conversation | Header menu, plus a bulk server job | Done | Server "delete conversations job" |
| Bulk: mark read / unread, star, assign, tag, export, delete | Bulk bar | Done | Read-state page S10; `conversation-bulk.test.js` |
| Bulk close | No closed or open state on conversations | Gap | — |

## Composer

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| SMS / MMS from a chosen number | "Send from number", attachments, the conversation number rule | Done | Server "send SMS / MMS / WhatsApp"; UX page C.1, C.2 |
| Email: from, subject, CC / BCC, attachments | Mailbox picker, subject, CC / BCC, attach | Done | UX page C.3; `server/test/email.test.js` (MIME, attachments) |
| WhatsApp, including templates outside the 24-hour window | WhatsApp channel; Meta template rule | Done | Server send tests; `conversations-channels.test.js` |
| Internal comment | Internal Note (never sent) | Done | Read-state page S3; server "notes" |
| @mention in an internal comment, with a notification | Type @ to get the team list. The note keeps the uids; each person mentioned gets a bell entry linking to the conversation | Done | UX page M.1 to M.4; server "@mentions"; `conversation-parity.test.js` |
| Snippets, emoji, merge fields | Insert snippet, emoji, merge field | Done | UX page C.2; `merge-field-picker.test.js` |
| Schedule send | More send options, then "Schedule Send…". A worker sends it | Done | Server "scheduled messages" |
| Reply on website chat, Facebook, Instagram | Chat channels when the contact wrote there | Done | `conversations-channels.test.js` |

## Calls

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| Call from the thread | Header Call button, then the browser dialer (Twilio Voice) | Done | UX page C.4; server "browser dialer", "voice webhooks" |
| Recordings and voicemail in the thread | Call bubbles with the recording player, proxied audio | Done | Server "recording audio is proxied"; `call-recordings.test.js`, `recording-playback.test.js` |

## Message details

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| Failed message: try again | Retry on a failed bubble | Done | Read-state page S3 (Retry shown, not marked read) |
| Message info: status and error code | ⋮, then Message info (sent, delivered, read and failed times; error code; sender; provider) | Done | Server "Message info"; read-state page S19; `message-info.test.js` |

## Inbox views

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| Manual Actions | Manual Actions Queue view | Done (opens and renders) | UX page P.5 |
| Snippets | Snippet Templates view | Done | UX page P.5 |
| Trigger Links | Trigger Links view | Done | UX page P.5; `server/test/messaging-gaps.test.js` |
| Analytics | Conversations Analytics view | Partial: counts what is loaded in the inbox | UX page P.5 |
| Settings | Phone & Dispatch Settings, including "mark read when I open them" | Done | UX page P.5; read-state page S20 |

## Right-hand Contact Details panel

| GHL | Here | Status | Evidence |
| --- | --- | --- | --- |
| Name and "View contact details" | Name, plus "Open contact record" | Done | UX page P.1 |
| Owner, Followers, Tags | Same | Done | UX page P.1 |
| Tabs: All fields / DND / Actions | Contact / Business / Notes / DND | Partial: no "Actions" tab. Workflows and opportunities are on the contact page | UX page P.2 |

## Header (owner request 8)

The conversation header and the contact page header show the full name, then "Company · Job title" on a second line.
Neither shows a phone number or an email address. On a phone, both lines sit inside one 40px tap target.

Evidence: UX page 8.1 to 8.7; `conversation-inbox-ux.test.js`; the phone layout test (header tap targets, no
horizontal scroll).

## Known gaps

These are listed above, and none is built yet:

- the Follower, Last Outbound Message Type and SLA filters;
- saved filter views;
- a closed or open conversation state, and bulk close;
- an "Actions" tab in the Contact Details panel.

Each needs new server data, so each is left for a follow-up.
