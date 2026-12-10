# Power dialer

Call a list of contacts one after another from the browser. One call at a time, started by the agent; never parallel or
predictive, no voicemail drop.

**Where:** Conversations > Power Dialer tab (`/account/:id/power-dialer`, pick a tag or smart list), or select contacts on
the Contacts page > Power dialer. Needs the Make calls permission.

**How it works**
- `server/migrations/999zzzzb_power_dialer.sql`: `power_dialer_sessions`, `power_dialer_items` (the queue).
- `server/src/conversations/powerDialer.js`: `/v1/accounts/:a/dialer-sessions` (list, create, get, change, `/next`,
  `/items/:item/dial`, `/items/:item/outcome`). At most 500 contacts per session. Left out and counted: no phone, Do Not
  Disturb for calls, same number twice, deleted, not assigned to a person limited to their own data.
- A session belongs to the person who made it. Admins may look at it, not call with it.
- Never twice: a contact is handed to one browser tab (a unique index allows one contact in hand per person), and every
  call must name the number of attempts so far, so a double click or a second tab is refused.
- Just before each call the server checks again: Do Not Disturb / deleted / no phone (skipped), calling hours (default
  08:00-21:00 in the contact's time zone, else the sub-account's; asks), called in the last 24 hours by anyone (asks).
- The call itself is the normal Dialer (`Dialer.jsx`) driven through `src/lib/dialerStore.js`
  (`startPhoneCall({ ref })`, then `ended` with the same `ref`). There is no second Twilio Device.
- The outcome and note go on the call's own record (`disposition`, `notes`), as the Dialer's after-call form does.
  "Call back" with a time makes a task.
- After a page reload nothing is called by itself: the page asks for the outcome of the interrupted call.

**Tests:** `server/test/power-dialer.test.js`, `tests/integration/power-dialer.integration.mjs` (Twilio is a stand-in).
