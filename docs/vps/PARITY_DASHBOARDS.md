# Custom dashboards (like GoHighLevel)

The Dashboard page of a sub-account opens the built-in **Overview** or a custom dashboard (`?dashboard=<id>|overview`).

| GoHighLevel | Ours |
|---|---|
| Several dashboards, picker, New | `src/components/dashboard/custom/DashboardHome.jsx` |
| Edit: add, remove, rename, resize, reorder widgets | `CustomDashboard.jsx`, `WidgetDialog.jsx` (drag, or the move buttons; nothing stored until Save) |
| Dates for the whole dashboard, refresh | same presets as the Overview |
| Rename, duplicate, delete, default, private / chosen people / everyone | More menu, `DashboardDialog.jsx` |
| Number, line, bar, donut, funnel, table, text | `WidgetView.jsx` |

Server: `server/src/dashboards/` (`model.js` what a widget may be, `metrics.js` the numbers, `routes.js`), table
`dashboards` (`server/migrations/999zzzza_dashboards.sql`). A new metric goes in `model.js`, `metrics.js` and
`widgetCatalog.js` (a test compares the lists). Every number is counted in SQL, with a date range.

## Who sees what
- Private: only its owner. Chosen people: they, the owner and admins. Everyone: the sub-account.
- The owner and admins change or delete one; viewers only look. Admins choose the default (it must be for everyone).
- Sharing a dashboard shares its layout, not numbers: each person sees only what they may see. "Only assigned data"
  people get their own records in every widget (for contacts this is stricter than the Overview); payments need
  `view_payments`.
- A save carries the version it started from; a late one gets 409 and overwrites nothing.

## Limits
- The funnel has no stage history: won = reached every stage, lost = up to the stage it was in.
- Open tasks and stage distribution show now, not the chosen dates.
- Answered incoming calls are not credited to a team member in Team performance.
- One currency per payments chart (the others are named); no currency conversion.
- No widget for ads, reviews or website visits, no scheduled emails, no live updates (Refresh).

Tests: `server/test/dashboards.test.js`, `tests/integration/dashboards.integration.mjs`.
