# Inasuitcase CRM: design system (as built)

The short version of what the code does today, so new screens match the old ones. The full rule book, with the
reasons, is `DESIGN-SYSTEM.md` at the repo root; this page is the quick reference. If the two disagree, the code wins:
fix whichever doc is wrong.

Where things live:

| What | File |
| --- | --- |
| Colour tokens (both themes) | `src/index.css` (`:root, [data-theme="dark"]` and `[data-theme="light"]`) |
| Tailwind names for the tokens | `tailwind.config.js` (`canvas`, `surface-1..4`, `ink`, `ink-2..4`, `line`, `line-2..3`) |
| Page kit (header, tabs, sections, empty states, pills, pagination, form dialog) | `src/components/app/kit.jsx` |
| Confirm / prompt dialogs | `src/components/app/confirm.jsx` (`confirmAction`, never `window.confirm`) |
| Primitives (Button, Input, Select, Dialog, Sheet, Table, Badge…) | `src/components/ui/*` |
| Theme choice (dark, light, dark nav + light content, light nav + dark content) | `src/lib/theme.js`, `src/lib/themeModel.js` |
| Keyboard for hand-built dialogs | `src/hooks/useDialogKeys.js` |

## Colours

Use the token classes, never a fixed hex. Every token has a dark and a light value, so a page written with tokens
works in all four themes without extra code.

| Role | Class | Dark | Light |
| --- | --- | --- | --- |
| Page ground | `bg-canvas` | #08090a | #f6f7f9 |
| Panel, card, table | `bg-surface-1` / `.panel` | #0f1011 | #ffffff |
| Hover, raised | `bg-surface-2` | #141516 | #f3f4f6 |
| Input on a panel, selected row | `bg-surface-3` | #18191a | #eaecf0 |
| Active chip / segment | `bg-surface-4` | #1c1d1f | #e1e4ea |
| Headings, values | `text-ink` | #f7f8f8 | #14161a |
| Body | `text-ink-2` | #d0d6e0 | #363b45 |
| Labels, meta | `text-ink-3` | #8a8f98 | #5c6370 |
| Quiet text: dates, "—", placeholders, resting icons | `text-ink-4` | #7e838b | #646b78 |
| Hairline | `border-line` | #23252a | #e2e4e9 |
| Input border, hovered panel | `border-line-2` | #34343a | #d0d4dc |
| Accent (one only) | `bg-primary`, `text-blue-300/400` | #2563eb | #2563eb |

Rules:

- **Contrast.** All four text inks are at least 4.5:1 on canvas and surfaces 1-3 in both themes
  (`tests/theme.test.js` checks it). `--ink-4` was 3:1 in dark until 2026-12-06 and is used for real text on 850+
  places, so it is held to AA as well. Do not put text in a lighter colour than `ink-4`, and do not put `ink-4` text on
  `surface-4`.
- **Status colours mean status only:** emerald = done/active, amber = warning/pending, red = error/destructive,
  blue = info/selected. Write them as `text-red-300`, `bg-red-500/10`, `border-red-500/25`: the light theme turns the
  300/400 text shades into dark shades of the same hue on its own.
- No violet/purple/indigo/pink, no second accent, no gradients or glows, no rainbow icon tiles. Icons are `text-ink-3`
  or `text-ink-4`.
- Overlays use `bg-scrim` (or `bg-black/60` in the older hand-built drawers); floating panels
  `shadow-[0_16px_48px_var(--shade-50)]`.

## Type

Manrope for everything; JetBrains Mono (`font-mono`) only for IDs, keys, codes and slugs.

| Use | Classes |
| --- | --- |
| Page title (one `h1` per screen, from `PageHeader`) | `text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink` |
| Dialog title | `text-[17px] font-semibold` (`DialogTitle`) |
| Section / panel title | `text-[14px] font-semibold text-ink` |
| Body, table cells | `text-[13px]`-`text-[13.5px] text-ink-2` |
| Labels, table headers, meta | `text-[12px]`-`text-[12.5px] text-ink-3`, labels `font-medium` |
| Pills, counts | `text-[11px]`-`text-[11.5px]` (the smallest size in the app) |
| KPI value | `text-[26px] font-semibold tabular-nums` (`StatCard`) |

Weights 400/500/600 only. Numbers in tables and stats use `tabular-nums`.

## Spacing and shape

- 4 px grid. Page padding comes from `<Page>` (`px-5 py-6`, `lg:px-8 lg:py-8`). Between page regions `gap-6`; inside a
  panel `p-5`; grid gaps `gap-3`.
- Heights: rows 40-44 px, buttons 32 (`sm`) or 36 px, inputs 36 px, toolbar controls 32 px (`h-8`).
- Radius: controls and chips `rounded-lg`; panels, cards and dialogs `rounded-xl`; pills `rounded-full`.
- Two boxes deep at most (a panel holds rows, not panels of cards).
- Widths: `<Page width="wide">` for lists and boards (Contacts, Opportunities, Conversations),
  `"narrow"` for settings forms, `"full"` for builders.

## Buttons

`<Button>` from `src/components/ui/button.jsx`:

| Variant | Use |
| --- | --- |
| `default` (solid blue) | The one main action of a region: "Add Contact", "Save". One per header / dialog footer. |
| `outline` | Secondary actions next to it: "Import", "Cancel", "Refresh". |
| `ghost` | Tertiary and icon-only actions in toolbars and rows. |
| `destructive` (solid red, white text) | The button that carries out a delete / remove / cancel: the confirm button of `confirmAction({ tone: "danger" })` and `FormDialog danger`, and page-level "Delete This Workspace". Row and toolbar triggers that open the confirm stay quiet (`ghost` with red text). |
| `link` | Inline text actions only. |

Sizes: `sm` (h-8) in toolbars and table rows, `default` (h-9) in headers and dialogs, `icon` for icon-only (always with
`aria-label`). Labels are Title Case verb + object ("Add Contact", "Create Workflow"). Loading labels end in "…".
Order in a footer: Cancel (outline) then the primary action, right aligned.

## Page anatomy

```
<Page width="wide">
  <PageHeader title="Contacts" description="…" actions={<><Button variant="outline">Import</Button><Button>Add Contact</Button></>}>
    <PageTabs items={…} value={tab} onChange={setTab} />
  </PageHeader>
  <Section flush>
    <Toolbar>search left · filters and actions right</Toolbar>
    table | <EmptyState …/>
    <Pagination …/>
  </Section>
</Page>
```

- `PageTabs` is the only top-level tab style (underline). It scrolls sideways on phones with no visible scrollbar;
  chip rows that scroll sideways must also be `shrink-0 no-scrollbar` or they collapse inside a flex column.
- Status chips: `<StatusPill tone="neutral|blue|green|amber|red">`.
- Lists with more than one page: `<Pagination>` (rows per page + "Page 1 of 4").

## Empty states

Use `<EmptyState icon title body action compact>` from the kit for every empty list, search with no results and
first-run screen:

- **icon**: the module's lucide icon, neutral (`text-ink-3` in a 40 px `surface-2` tile).
- **title** says what is missing: "No contacts yet", "No matching opportunities".
- **body** says what to do next, one sentence: "Import a CSV or add your first contact."
- **action**: the same primary action as the page header (or "Clear filters" / "Show all statuses" when filters
  caused it).
- `compact` inside panels and side cards; full size when it fills a page section.

Filtered-to-nothing and truly empty are different states: the first offers to clear the filter, the second to create.

## Dialogs, drawers and keyboard

- New dialogs use `<Dialog>` / `<FormDialog>` (Radix: focus trap, Escape, scroll lock, `aria-*` built in). Drawers use
  `<Sheet>`.
- Open them from a plain button with `open` state; no `<DialogTrigger>` needed. `DialogContent` / `SheetContent` give
  focus back to that button on close (`src/lib/returnFocus.js`; Radix alone only does it for its own Trigger), or to the
  last control still on the page when the opener is gone (a menu item). `tests/return-focus.test.js` keeps it.
- Older hand-built dialogs and drawers keep working with `useDialogKeys(onClose, { active })`: focus moves in, Tab
  stays inside, Escape closes, focus returns to the opener. `tests/dialog-keys.test.js` fails for a new hand-built
  `role="dialog"` without it.
- Every control shows keyboard focus: buttons have the ring built in; a custom control with `outline-none` adds
  `focus-visible:ring-*`, or its wrapper adds `focus-within:ring-*` (`tests/focus-visible.test.js` checks selects).
- Icon-only buttons carry `aria-label`; decorative icons `aria-hidden="true"`; every input has a visible `<label>` or an
  `aria-label` (the placeholder is not a label).
- Secret fields (API tokens, auth keys, webhook passwords) are `type="password" autoComplete="new-password"`. Chrome
  ignores `autocomplete="off"` there and fills in the user's own saved login.

## Section headers and segmented controls

- `Section` headers wrap: on phones the actions (button, pill, switch) drop under the title instead of squeezing it.
- `Segmented` labels never wrap inside a pill; the control scrolls sideways when it does not fit.

## Responsive

- Check 1440, 768 and 375 px. No page may scroll sideways at 375 px; wide tables scroll inside their own
  `overflow-x-auto` box.
- The sidebar becomes the top menu below `md`; header actions wrap under the title; toolbars wrap.

## Checking a screen

1. Light and dark (theme menu in the top bar), plus one mixed theme.
2. 375 px and 768 px.
3. Tab through it: every stop visible, Escape closes what opened.
4. Empty, loading ("Loading…"), error and filled states.
