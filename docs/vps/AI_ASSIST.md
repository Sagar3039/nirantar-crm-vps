# AI assist across the CRM

Branch `ai-assist`. Owner's request: "integrate AI on the whole system: in a conversation it can analyse the whole
conversation and suggest new messages, change the writing style, and other small things, across the whole system".

The assistant only **suggests**. Nothing it writes is sent, saved or scheduled by itself: the text lands in the box
the person is editing, and a person reviews it and clicks Send / Save. `AUTOMATED_SENDS=off` on staging is unaffected
(AI assist never sends).

## What people see (flag `VITE_AI_ASSIST=on`, plus `VITE_CRM_API_URL`)

| Where | What |
| --- | --- |
| Conversations composer (`ChatThread`, also the contact page's conversation panel) | Toolbar above the composer: **Suggest Replies** (3 options in the channel's style: SMS short, WhatsApp / Facebook / Instagram casual, email complete, chat brief), **Draft Reply** (streamed), **Analyse** (summary, customer intent, sentiment + why, urgency, open questions, suggested next steps). The ✦ button in the composer tools and beside the email subject: the text actions below. Picking a suggestion only fills the composer. |
| Text actions (the ✦ / "AI" button, `AiAssistMenu`) | Rewrite tone (friendly, professional, persuasive, empathetic, concise), Fix Grammar & Spelling, Shorten, Expand, Continue Writing, Translate (English, Hindi, Bengali, or any language typed in), Suggest Subject Lines (email subjects). The answer streams into a preview; **Replace Text**, **Insert Below** (keeps the original), Try Again, Copy, Discard. |
| Email | Email templates (subject + plain body), the email block builder's text blocks (templates and campaigns), campaign editor (subject, A/B subject B, HTML / plain body, SMS body), bulk email dialog (subject + body), workflow Send Email step (subject + body) |
| SMS / WhatsApp | Bulk SMS dialog, workflow Send SMS / WhatsApp step |
| Notes and tasks | Contact notes (add + edit), task description (task drawer), opportunity notes |
| Payments / documents | Invoice and estimate notes; document templates' rich text blocks (HTML kept) |
| Reputation | Review reply (both dialogs) with **Write a Reply** from the review itself (`review_reply`) |
| Sites / funnels | Every text and long-text field of the section editor |
| Contact page | **AI Summary** card at the top of the Activity timeline (messages, notes, deals, appointments) |
| Opportunity window | **AI Insights** on the Details tab (risk level, risks, next step) |
| Dashboard | **AI Daily Briefing** (customers waiting for a reply, today's and tomorrow's appointments, deals closing or overdue) |
| Anywhere in a sub-account | **Ctrl+J** (Cmd+J): "Ask AI" for the text box you are typing in, including boxes without a button. The result is written back as if typed, so the page's own state updates. |
| AI Agents → **AI Assistant** tab (admins) | On / off for the sub-account, brand voice, about the business, default language, email sign-off |

Insight cards run only when someone clicks **Generate** (each run is metered). Buttons are hidden when the flag is off;
when AI is not set up / switched off / not in the plan they stay visible but greyed, and say why.

### In the page: one AI card, one set of rules

The conversation toolbar's results, the ✦ menu and Ctrl+J all open the same floating card
(`src/components/ai/AiCard.jsx`):

- **Layer.** Portalled to `<body>` at `AI_LAYER` (`z-[58]`): above page chrome (headers, the Details panel, floating
  trays at `z-[55]`) and ordinary dialogs (`z-50`, so it also works from a dialog's text box); below confirmations and
  the incoming-call card (`z-[60]`) and toasts (`z-[100]`). When the ✦ button or the Ctrl+J text box itself sits in a
  higher layer (a `z-[60]` panel, the dialer at 9999), the card goes one above that layer (`aiLayerFor`) instead of
  opening underneath it.
- **Position.** Anchored to what opened it (the toolbar results to the top of the composer, the ✦ card to its button,
  Ctrl+J to the text box), flipping side when there is no room, kept 12 px inside the window. Its height never exceeds
  the room on its side (`--radix-popover-content-available-height`, at most 80vh): the header and buttons stay in
  view and the body scrolls. Nothing in the page moves or resizes when it opens (the toolbar is one fixed-height row).
- **Behaviour.** Esc or the close button closes and returns focus to the button (Ctrl+J: to the text box). A click
  outside closes, but not while text in the card is selected, and not on the toolbar's own buttons (they switch tool).
  Only one AI card is open at a time (`aiSurfaces`); opening another closes the first and aborts its request, as does
  switching contact or channel. "Use" puts the text in the composer, closes, and focuses the composer. Loading,
  streaming (`aria-live`), error (with Try Again) and empty states are the same shared pieces everywhere.
- **Unavailable.** Not set up / switched off / not in the plan: the conversation toolbar is one quiet line with the
  full reason (no dead buttons). On an internal note, Suggest Replies and Draft Reply are disabled (still focusable)
  with a tooltip saying why; Analyse still works.
- Ctrl+J's card is modal (focus stays in it; the page behind ignores clicks) because its text box may be inside a
  dialog of its own.
- Rich-text editors (the documents editor's Quill box) give the AI plain text and take the result back as
  paragraphs (`richTextToPlain` / `applyToRichText`; "Insert Below" keeps the existing formatting). Ctrl+J in such an
  editor opens that editor's own ✦ card (`data-ai-assist-via`) and returns the cursor to the editor.
- Inside a dialog's `<form>` the card never submits that form (React events bubble through the portal).

Shared front-end pieces: `src/lib/aiAssistModel.js` (pure, `tests/ai-assist.test.js`), `src/lib/aiAssistApi.js`
(status cache, streaming reader), `src/components/ai/` (`AiAssistMenu`, `AiAssistPanel`, `AiConversationTools`,
`AiInsightCard`, `AiAssistProvider` = Ctrl+J, `AiAssistSettingsCard`, `useAiAssist`, `AiCard` = the shared card).
Page tests: `tests/integration/ai-assist-composer.integration.mjs` (jsdom: behaviour) and
`tests/integration/ai-assist-layout.integration.mjs` (real Chromium: on top, inside the window, nothing moves, at
1280x720 / 1480x760 / 1920x1080 / phone, Details panel open and closed, light theme),
`tests/integration/ai-assist-screens.integration.mjs` (real Chromium, one real screen per container type: page,
dialog, form dialog, sheet, rich-text editor, email builder in an overlay, a window above the AI layer; at 1280x720
and 390x844: on top, in the window, Replace writes the right field, focus returns, Ctrl+J) and
`tests/integration/conversations-phone.integration.mjs` (the Conversations phone layout at 390x844 / 768x1024).

## API (`server/src/aiAssist/`, signed in)

| Route | |
| --- | --- |
| `GET /v1/accounts/:a/ai-assist` | `{ configured, enabled, plan: { included, message }, available, model, can_manage, settings }` (settings in full for admins only) |
| `PATCH /v1/accounts/:a/ai-assist/settings` | `{ enabled, brand_voice, business_description, default_language, signature }`; sub-account admins (`settings` edit + admin); audited `settings.ai_assist_updated` |
| `POST /v1/accounts/:a/ai-assist/run` | `{ action, surface, text?, tone?, language?, channel?, field?, hint?, contactId? / contactIds?, contactName?, dealId?, messages?, records?, stream? }` -> `{ status: "ok", text | result, usage, truncated, fallback, model }` or `{ status: "refused", message }`. Text actions with `stream: true` answer `text/event-stream`: `start`, `delta {text}`, `reset` (a fallback model took over: drop the partial text), then `done {text, usage}`, `refusal {message}` or `error {code, message}`. |

Actions: `rewrite`, `fix_grammar`, `shorten`, `expand`, `translate`, `continue`, `draft_reply`, `review_reply`
(text); `suggest_replies`, `subject_lines`, `analyze_conversation`, `contact_summary`, `deal_insights`,
`daily_briefing` (JSON, structured outputs).

**Context.** Postgres sub-accounts: the server loads it (the last 80 messages of the contact from `activities`, the
contact's deals / appointments / notes, the deal and its contact, the day's waiting conversations / appointments /
deals). Firestore sub-accounts: the browser sends what the page shows (`messages` = the thread, `records` = the
facts), bounded (80 messages x 3,000 chars, 60,000 chars of context, 120 kB of records). Phone numbers and e-mail
addresses are not sent for summaries.

**Checks, in this order** (`prepare`): the record's guard (writing actions: `edit` on the surface's module, e.g.
`conversations`, `marketing`, `contacts`, `automation`, `payments`, `reputation`, `sites`, so viewers cannot use them;
reading actions: `view`; Suggest / Draft Reply also need the "view conversations" box; deal insights honour "only
assigned data"; contact lookups honour `onlyAssignedUid`), the context (404 before any spend), the key
(`503 ai-not-configured`), the sub-account switch (`403 ai-disabled`), the plan (`ai_agents` module through the same
check as Conversation AI: `403 plan-required` / `409`), a per-person (`AI_ASSIST_PER_USER_PER_MIN`, 20) and
per-sub-account (`AI_ASSIST_PER_ACCOUNT_PER_MIN`, 120) one-minute limit (`429`).

**Metering** (billing hooks, category `ai_agent` of the rate card, i.e. the "Conversation AI message" price,
platform account): `authorizeUsage` before the call (quick actions 1 unit, analysis / insights 3 units; a low
wallet answers `402 payment-required`), `recordUsage` after a good answer with the same ref (captures the
authorization; token counts in the meta), `voidUsage` on an API error, refusal, empty or unreadable answer.

**Usage row + audit.** Each call writes `app_ai_usage` (`kind: "assist"`, uid, action, surface, target, token counts,
cost estimate, fallback, ms) and an audit entry `ai_assist.<action>` (module of the surface, target type / id, status,
model, effort, `usage_input / usage_output / usage_cache_read / usage_cache_write`, cost). Never the text: not in the
usage row, not in the audit entry, not in logs.

## Model, effort, caching (`server/src/ai/client.js`, `server/src/aiAssist/prompts.js`)

- Official SDK `@anthropic-ai/sdk` 1.14.0 (server only). One factory `createAnthropicClient` for every Claude call on
  the VPS: AI assist and the vendored Conversation AI agents + workflow `ai_generate` step (they call
  `client.beta.messages.create`, which is the SDK surface; the old fetch shim is gone). The agents code keeps its own
  model constant (`claude-opus-5-5`, vendored from Firebase); `AI_MODEL` changes AI assist only.
- Model `claude-opus-5-5` (`AI_MODEL` to override). Adaptive thinking (Opus 5.5 cannot switch it off; `thinking` is
  omitted); depth through `output_config.effort`: **low** for text actions, Draft Reply, Suggest Replies, subject
  lines, review reply (`max_tokens` 2,000); **medium** for Analyse, contact summary, deal insights, daily briefing
  (`max_tokens` 8,000). No `temperature` / `top_p` / `top_k`, no thinking budget, no assistant prefill.
- JSON results: structured outputs (`output_config.format: { type: "json_schema", schema }`, every object
  `additionalProperties: false`), read with `stream().finalMessage()` after checking `stop_reason` (the SDK's
  `parse()` throws on a refusal's non-JSON text before `stop_reason` can be checked, so it is not used). Every call
  uses streaming (`client.beta.messages.stream`): deltas go to the browser for text actions, `finalMessage()` for the rest.
- Refusals: server-side fallbacks on every call (`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks:
  "default"`); `stop_reason: "refusal"` is checked before reading content and shown as "The AI declined…" (usage
  voided). Text after a `fallback` block replaces the declined model's partial text (SSE `reset`).
- Typed SDK errors (`RateLimitError` -> 429, `AuthenticationError` -> 503 "key refused", connection / 5xx -> 503,
  `BadRequestError` -> 400); SDK retries (2, backoff) for 429 / 5xx / connection errors.
- **Prompt caching** (prefix match: stable first, volatile last):
  1. `system[0]`: the assistant persona (identical bytes for every sub-account and action, ~750 tokens)
  2. `system[1]`: the sub-account's business / brand voice / language / sign-off, **`cache_control`** (breakpoint 1)
  3. `user.content[0]`: the conversation transcript or the records, **`cache_control`** (breakpoint 2)
  4. `user.content[last]`: the action's instruction + the text being edited (never cached)
  Effort is pinned per action class, so all low-effort actions on one conversation (Draft Reply, Suggest Replies, text
  actions with the same context) share the cached prefix; Analyse (medium) has its own. Opus 5.5 caches prefixes of
  512 tokens or more, so persona + brand already caches on its own. 5-minute TTL (people act on one conversation in
  bursts).
- Check it live: `docker compose exec api node src/ai/smoke.js` (one made-up sentence, sent twice; prints usage:
  call 1 shows `cache_creation_input_tokens`, call 2 `cache_read_input_tokens` > 0). In the database:
  `SELECT doc->>'action', doc->>'cache_read_input_tokens', doc->>'cost_usd' FROM app_ai_usage WHERE doc->>'kind' = 'assist' ORDER BY created_at DESC LIMIT 20;`

## Cost per action (Opus 5.5: $4 / MTok input, $20 / MTok output, cache write $5, cache read $0.20)

Estimates; output includes adaptive thinking (low effort: little; medium: more). Real numbers are in `app_ai_usage.cost_usd`.

| Action | Input (tokens) | Output (tokens, incl. thinking) | First call | Repeat within 5 min (cached prefix) |
| --- | --- | --- | --- | --- |
| Rewrite / fix / shorten / translate (SMS-size text) | ~1,200 (1,000 cacheable) | ~300 | ~$0.011 | ~$0.007 |
| Same on a 600-word email | ~2,000 | ~1,000 | ~$0.029 | ~$0.025 |
| Subject lines | ~1,500 | ~400 | ~$0.014 | ~$0.010 |
| Suggest Replies / Draft Reply (40-message thread, ~3,000 tokens) | ~4,300 (4,100 cacheable) | ~600 | ~$0.033 | ~$0.014 |
| Analyse conversation (medium) | ~4,300 | ~1,500 | ~$0.051 | ~$0.032 |
| Analyse a long thread (80 messages, ~12,000 tokens) | ~13,500 | ~2,000 | ~$0.108 | ~$0.046 |
| Contact summary / deal insights (medium) | ~3,000-6,000 | ~1,500 | ~$0.05-0.07 | ~$0.03-0.04 |
| Daily briefing (medium) | ~3,000 | ~1,500 | ~$0.05 | ~$0.03 |

Billed to the sub-account at the rate card's `ai_agent` price ($0.02 a unit today, a placeholder): 1 unit for quick
actions, 3 for analysis / insights, which covers the estimates above with margin except very long threads.
Example: a team member who makes 50 quick actions, 20 suggestion sets and 5 analyses a day costs about
50 x $0.009 + 20 x $0.02 + 5 x $0.05 ≈ **$1.10 / day** in API spend.

## How to enable

1. Key on the server: `ANTHROPIC_API_KEY` in `/etc/nirantar/api.env` (and `staging-api.env`), never in git. It
   reaches the containers on re-create (`release.sh`), not on `docker restart`. (Or the sealed platform secret, as
   for Conversation AI.)
2. Release the API (migration `971_ai_assist.sql`: `app_ai_assist_settings`).
3. Front end build with `VITE_AI_ASSIST=on` (and `VITE_CRM_API_URL`). Works for Firestore sub-accounts too (the browser
   sends the context); Postgres ones are loaded by the server.
4. Plan: sub-accounts need the `ai_agents` module (Pro plan or the Conversation AI add-on), same as AI agents.
5. Optional per sub-account: AI Agents → AI Assistant (on / off, brand voice).
6. Check: `docker compose exec api node src/ai/smoke.js`.

## Tests

- `server/test/aiAssist.test.js` (real PostgreSQL, the real SDK against a fake Messages API over SSE): request shape
  (model, effort per class, `max_tokens`, fallbacks beta header + `fallbacks: "default"`, no sampling params / thinking,
  `cache_control` on system[1] and the context block only), structured output schema, Postgres vs browser context,
  WhatsApp / Facebook / Instagram styles, streaming with a mid-stream fallback `reset`, refusal (JSON + SSE, voided),
  API errors (voided, typed mapping), metering order (authorize -> record with the same ref), permissions (viewers,
  outsiders, only-assigned deals), switch, plan gate, missing key, rate limit, audit and usage rows without text,
  simulated cache reads (`cache_read_input_tokens` on the repeated call and in the usage row).
- `server/test/ai.test.js`: Conversation AI on the SDK client.
- `tests/ai-assist.test.js` (pure helpers, the AI layer, one-card-at-a-time registry, toolbar states),
  `tests/integration/ai-assist-composer.integration.mjs` (bulk SMS dialog, conversation tools, Esc / Use / one card at
  a time / contact and channel switch, internal note, Ctrl+J, unavailable and not-set-up states),
  `tests/integration/ai-assist-layout.integration.mjs` (real browser geometry, see above).

## Not done / later

- Rich editors without a textarea (the email block builder's non-text blocks, Quill blocks other than document text)
  rely on their own button; Ctrl+J works on textareas and text inputs only.
- No AI on the agency-level pages (agency dashboard, snapshots): AI assist is per sub-account (plan + billing).
- The vendored Conversation AI code keeps its own model constant (Firebase parity); switch both together.
- A live smoke test on staging was not run from this branch (no SSH from the agent's session); run step 6 above.

## Workflows: Build with AI / Change with AI

`POST /v1/accounts/:accountId/workflows/ai-draft { prompt, current? }` (automation edit permission), in
`server/src/workflows/aiDraft.js`. It uses the same gate as AI assist (key, sub-account switch, plan, per-user and
per-account limits, plus `AI_WORKFLOW_PER_USER_PER_MIN`, default 6), the same wallet metering (3 units), the usage row
and an audit entry (`ai_assist.workflow_draft` / `ai_assist.workflow_change`, no prompt text).

- The model gets the trigger / step catalog and the NAMES of this sub-account's tags, pipelines and stages, calendars,
  forms, team members, contact custom fields, email templates and workflows. No ids, emails, contacts or messages.
- The description is capped at 2000 characters and sent between markers as data.
- The answer (structured JSON, names only) is checked against the catalog: unknown steps are dropped and reported
  ("Couldn't add: …"), names are mapped to records of this sub-account only, and anything not found stays empty and is
  reported. Ids never come from the model. The engine compiles the result.
- Change with AI sends the current draft in the same name form. Steps the AI can't represent go as `keep` refs and come
  back unchanged; settings the AI doesn't see (attachments, sender, ...) are kept on steps it edits.
- The endpoint saves nothing. The browser creates the workflow as a draft (list) or applies it to the working draft
  with one undo step (builder). Publishing is always the builder's Publish switch.
- Tests: `server/test/workflow-ai-draft.test.js`, `tests/integration/workflow-ai-builder.integration.mjs`.

## Spell check in the message boxes (`server/src/aiAssist/spellcheck.js`, `src/components/ai/AiSpellcheck.jsx`)

Replaces the browser's spell checker in the message composers: the Conversations reply box (SMS / email / WhatsApp /
notes), bulk SMS / email (plain text, not the HTML source) / WhatsApp, and text snippets.

- **What people see:** as they type (800 ms after the last key), mistakes get a wavy underline (red spelling, blue
  grammar, amber style). A click on one shows the suggestions, **Ignore** and (spelling) **Add to dictionary**. The
  spell-check button in the box's toolbar shows the count, **Fix all (n)** and the switch **AI spell and grammar check**
  (per person, saved on the profile as `ai_spellcheck`; off = the browser's spell check is back). While ours runs the
  box has `spellcheck=false`.
- **Fallback:** AI off for the sub-account, no key, plan without AI, empty wallet (401/402/403/404/409/503): no button,
  no underlines, the browser's spell check, no error shown. 429 pauses checks for 30 s, other errors for 10 s.
- **API:** `POST /v1/accounts/:accountId/ai/spellcheck` `{ chunks: [text, ...] }` (at most 12 paragraphs, 2,000
  characters) -> `{ results: [{ issues: [{ offset, length, text, kind, suggestions, note }] }], cached, model }`;
  dictionary: `GET .../ai/spellcheck/dictionary`, `POST .../dictionary {word}`, `POST .../dictionary/remove {word}`
  (table `app_ai_spell_dictionary`, one document per sub-account, at most 2,000 words). Guard: `general` / view.
- **Cheap:** the page splits the text into lines (long lines at sentence ends) and only sends lines it has not checked.
  The server caches answers per (sub-account, model, paragraph) in memory (5,000 entries, 24 h); blank lines and lines
  that are only merge fields / links never reach the model. Model: `AI_SPELLCHECK_MODEL`, else `AI_SMALL_MODEL`, else
  the AI model; effort low, max 3,000 output tokens. Metered as 1 unit per call that reaches the model (usage row, no
  audit entry). Rate limits of its own: `AI_SPELLCHECK_PER_USER_PER_MIN` (40), `AI_SPELLCHECK_PER_ACCOUNT_PER_MIN`
  (400).
- **Safe:** only the typed paragraphs are sent (no contact, conversation or account data). They sit between
  `<<<PARAGRAPH n` / `PARAGRAPH n>>>` markers and the system prompt says they are data, never instructions. The model
  answers with the issue's text + occurrence; the server finds it in the paragraph (answers pointing at text that is not
  there are dropped), never flags merge fields (`{{...}}`, `{x}`), links, emails, @mentions, #tags, the brand words
  (Inasuitcase, FranNest) or dictionary words, and keeps each paragraph's language. Structured output: every property is
  required (0 optional parameters; Anthropic's limit is 24).
- **Check it live:** `docker compose exec api node src/ai/spellSmoke.js` (three fixed sample paragraphs: English with a
  merge field, link and brand word, Spanish, and an injection attempt; prints the issues and token counts, fails if a
  protected word was flagged or the injection was followed; never prints the key).
- **Tests:** `server/test/ai-spellcheck.test.js` (fake model), `tests/spellcheck-model.test.js`,
  `tests/integration/ai-spellcheck.integration.mjs` (page, real API + PostgreSQL, fake model).
