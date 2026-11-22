# Opportunities / Pipelines behaviour sweep (2026-11-22)

Scope: the Opportunities board (`src/components/pipeline/**`, `src/pages/account/Opportunities.jsx`,
`src/pages/Pipelines.jsx`), `src/lib/pipelineOps.js`, Settings > Opportunities & Pipelines, and the server code that
writes opportunities (`functions/src/lib/dealModel.js`, workflow "Create / update opportunity", public API, lead ads,
the legacy `Opportunity` migration). Compared with GoHighLevel Opportunities: board and list, drag between stages,
statuses and lost reasons, filters and saved views, bulk actions, totals and currency, the opportunity window,
import, pipeline / stage management, permissions, live updates and workflow triggers.

Method: read each path end to end, write a test that fails on the old code, fix, re-run. Line numbers below are in the
code before the fix (commit `b89ec5c`).

New tests:

- `tests/pipelines-sweep.test.js` (in `npm test`): real `src/` modules on the in-memory Firebase fake, loaded through
  the new `tests/helpers/src-loader.js` (resolves `@/`, extension-less imports, `firebase/*`, `sonner`).
- `tests/integration/opportunities-board.integration.mjs` (in `npm run test:pages`): the real `PipelineBoard` mounted
  in jsdom with a live fake database: ₹ totals, drag and drop (and a refused drag), a teammate's live change followed
  by a save from the opportunity window, the Filters panel, pipeline order.
- `functions/test/pipelines-sweep.test.js` (in `npm --prefix functions test`).

Before the fixes: 13 of 14 front-end unit tests, 4 of 20 page checks and 3 of 4 server tests failed (the others
document behaviour that must stay: real moves still fire workflows, refused drags keep the card in place).

## Bugs found and fixed

| # | Bug (what the user saw) | Cause | Fix | Test |
|---|---|---|---|---|
| 1 | **Renaming a stage fired "Pipeline stage changed" workflows** (SMS, emails, tasks...) for every older opportunity in that stage, although nothing moved. | `src/components/pipeline/manage/pipelineAdmin.js:27` relinked name-only deals with `{ stage_id, stage: newName }` in one write. The deal had no `stage_id` before, so the engine compared names (`functions/src/automation/engine.js:298` `dealStageMoved`): "Proposal" -> "Quote Sent" = a move. | Relink writes only `stage_id` (old name kept); the existing `renameStageOnDeals` then renames by id. Neither write is a move for the engine; real moves still are. | `tests/pipelines-sweep.test.js` "renaming a stage"; `functions/test/pipelines-sweep.test.js` "renaming a stage: the two-step relink..." |
| 2 | **Saving the opportunity window undid what others changed meanwhile**: a teammate drags the deal to another stage (or a workflow tags it / changes status) while it is open; you edit the value and save; the deal jumps back to the old stage and loses the tag. Saving without changes also rewrote everything. | `src/components/pipeline/OpportunityModal.jsx:415` saved the full form, loaded when the window opened; `PipelineBoard.jsx:1449` passed the snapshot taken at click time (header showed stale status / value too). | The window writes only the fields that differ from what it loaded (`changedDealFields` in `modal/opportunityForm.js`; `id` and `pipeline_id` always kept); nothing changed = nothing written. The board passes the live deal, so the header follows real-time changes. Also covers the contact page (same window). | unit "opportunity window: only what was changed is written"; page "window: saving keeps the teammate's stage / tag" |
| 3 | **Filters offered custom fields that can never match**: "Deal Value", "Probability", "Close Date", "Stage", "Source", "Lost Reason", "Assigned To", "Created By" (created by default in Settings > Custom Fields). Filtering on any of them emptied the board. The import offered them as columns too. | `board/useBoardData.js:285` listed every opportunity custom field; the opportunity window hides those built-in-named ones (`modal/opportunityForm.js` `isOpportunityCustomField`), so nothing ever writes them. Same in `ImportOpportunitiesModal.jsx:152`. | Board (`boardCustomFields` in `board/boardModel.js`) and import use the window's rule, so all three agree. | unit "board filters only offer custom fields that something writes"; page "filters: ..." |
| 4 | **Opportunities created by workflows, the public API or Facebook / Instagram lead ads showed "$" in Indian accounts** (next to "₹" column totals) when the account had no saved business currency. | `functions/src/lib/dealModel.js:56` `currencyFor` fell back to USD (the browser was fixed earlier, the server copy was not). | Same rule as `src/lib/localeDefaults.js` `currencyForAccount`: saved currency, else the account's country, else its time zone's country, else INR. | `functions/test/pipelines-sweep.test.js` "currencyFor..." and "a workflow-created opportunity in an Indian account..."; `functions/test/agency-api.test.js` now expects INR for an account with nothing set |
| 5 | **Older opportunities migrated from the legacy `Opportunity` collection** came out in USD, with a flat 50% win probability (weighted totals and forecast wrong) and no stage id. | `functions/src/wave/crmModel.js:65` `currency: o.currency \|\| "USD"`, `:67` probability forced to 50 / 100 / 0. | Account currency (passed by `wave/crm.js`), probability `null` (= the stage's, as everywhere else), stage linked by id. | `functions/test/pipelines-sweep.test.js` "legacy Opportunity -> Deal migration..." |
| 6 | **Stage moves made from a contact's page were missing from the Forecast tab** (time in stage, stage-to-stage conversion) and logged as one "status" or "moved" line. | `modal/ContactOpportunities.jsx:105` logged `Stage updated to "X"` without stage ids; Forecast reads `to_stage_id` or `Stage changed ... to "X"` (`forecast/forecastMath.js` `parseStageMove`). | Same entries as the board: a move with `from_stage_id` / `to_stage_id` / `pipeline_id` and the board's wording, plus a separate status entry. `logDealActivity` accepts those fields. | unit "contact-page stage moves are logged the way Forecast reads them" |
| 7 | **Contact search / "existing contact" check in the opportunity window missed Indian numbers typed without +91** ("98765 43210" vs stored "+919876543210"), so a second contact was created for the same person. | `modal/records.js:110` only tried "+1" + digits; `:148` required the exact typed string. | `phoneLookupVariants` (typed, digits, +digits, +dial + national number for the viewer's country, India and +1); the existing-contact check uses one `in` query over those. | unit "contact lookups find Indian numbers typed without +91" |
| 8 | **Pipelines created or duplicated in Settings > Opportunities & Pipelines jumped to the top of the board's pipeline list** (before older ones). | `settings/subaccount/PipelinesSettings.jsx:69,80,97` wrote `created_date` / `updated_date`; the board sorts on `created_at` (`board/useBoardData.js:150`). | Settings writes `created_at` / `updated_at`; the board's sort (`sortPipelines`) also reads `created_date` for pipelines already saved. | unit "pipeline order"; page "pipelines: default first, then oldest first..." |
| 9 | **CSV export of the default pipeline**: opportunities saved without a pipeline (shown on the default board) exported with an empty Pipeline column and a 50% probability instead of their stage's. | `board/boardModel.js:421` looked up the pipeline by `pipeline_id` only. | `buildDealsCsv({ fallbackPipeline })`; the board passes its default pipeline. | unit "CSV export of deals saved without a pipeline" |
| 10 | **Raw Firestore messages in toasts and the import report**, e.g. "Could not save the pipeline. (No document to update: projects/.../Pipeline/x)" when someone else deleted it, or "Transaction too big..." / "Function WriteBatch.set() called with invalid data..." in an import report. | `manage/pipelineAdmin.js:55` `friendlyError` appended `err.message` for any error; `manage/importRunner.js:27` used `err.message`. | Firebase errors are turned into sentences by code (not-found, failed-precondition, resource-exhausted, invalid-argument...); our own messages ("still has 3 opportunities...") are still shown. Import reasons moved to `importModel.importErrorReason`. | unit "plain-words errors" |

## Checked and working (covered by the new page test or existing tests)

- Drag between stages writes `stage_id` + name + `last_stage_change`, logs the move with stage ids, the card moves
  live; a refused write shows "You do not have permission to move this opportunity." and the card stays (Firestore's
  latency compensation is the optimistic update and its rollback).
- Won / lost / abandoned from the card menu and the drop dock; Lost always asks for a reason (pipeline list, else the
  account's, else the default list); reopening clears the reason.
- Bulk actions go through the BulkAction lifecycle (record first, live counters, finish); unchanged deals count as done.
- Workflow triggers: board, bulk, import updates and the API all write through `dealWriteFields`, and the engine fires
  stage / status / owner / changed events (existing `automation-opportunities.test.js` + the new rename test).
- "Only assigned data" staff: owner / follower queries everywhere, own deals on create (rules + client agree).
- Totals and weighted values are numbers (`dealWriteFields`, rules require `value is number`), per-stage probability.

## Left as is (with reason)

- **Bulk stage / status changes write no per-deal Activity entry**, so the opportunity's Activity tab and the
  Forecast stage history do not show them (the Bulk Actions record does). Adding one Activity doc per deal means up to
  hundreds of extra writes per action and the same number of Activity trigger runs (contacts' Last Activity); needs a
  product decision.
- **Dragging a not-yet-migrated legacy `Opportunity` card** re-creates it as a Deal marked `migrated_from`, which the
  engine skips, so that first move fires no "stage changed" workflow. Rare: the board migrates legacy docs on load.
- **Cards and the list show a deal's own stored currency** (old deals stamped USD by the bugs above still show "$").
  Which stored USD values were really USD cannot be told apart; a data fix is a separate decision.
- **Server reports** (`functions/src/reporting/math.js` `currencyOf`) and the client report model
  (`src/components/marketing/reporting/reportData.js`) still fall back to USD; outside this sweep (reporting).
- Stage deletion / rename does not touch deals saved with an empty `pipeline_id` (shown on the default pipeline): they
  fall into the first column if their stage is deleted. Very old data only.
