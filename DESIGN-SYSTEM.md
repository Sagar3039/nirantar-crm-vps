# Nirantar app design system

The app follows the landing page: a Linear-style dark product UI. This is the rule book every screen is
built to. It distils the five installed skills (`.claude/skills/`): Taste (one system, plain copy, quiet
motion, no violet), Vercel Web Interface Guidelines (a11y, focus, forms, typography, states), Awesome
Design's `linear.app/DESIGN.md` (surfaces, type, radii, density), Image-to-Code (match a reference
precisely: spacing, alignment, hierarchy), and Playwright CLI (check every screen in a real browser).

## Tokens (Tailwind classes)

| Role | Class | Value |
|---|---|---|
| Page ground | `bg-canvas` | #08090a |
| Panel / card | `bg-surface-1` (or `.panel`) | #0f1011 |
| Raised / hover | `bg-surface-2` | #141516 |
| Inputs on panels, selected rows | `bg-surface-3` | #18191a |
| Active segment / chip | `bg-surface-4` | #1c1d1f |
| Text: headings, values | `text-ink` | #f7f8f8 |
| Text: body | `text-ink-2` | #d0d6e0 |
| Text: meta, labels | `text-ink-3` | #8a8f98 |
| Text: disabled, placeholders, icons at rest | `text-ink-4` | #62666d |
| Hairline | `border-line` | #23252a |
| Strong hairline (inputs, hovered panel) | `border-line-2` | #34343a |
| Accent (one only) | `bg-primary` / `text-blue-300/400` | #2563eb |

### Light mode

The table shows the dark values. The theme menu beside "?" in the top bar offers four themes (`src/lib/themeModel.js`):
dark, light, dark navigation with light content, light navigation with dark content. The content's look goes on `<html>`
(`src/lib/theme.js` puts `data-theme="light"` there), so dialogs, popovers, dropdowns and toasts follow the content; the
three layouts put the navigation's look on their sidebars, mobile menu and top bar (`data-theme={navTheme}`). The same
classes then take the values of the nearest `data-theme` in `src/index.css`, so pages need nothing of their own.
Landing, sign-in, booking, forms, published sites and the portal keep their own look. So, on every CRM screen:

- Use the classes above, never a fixed dark hex (`bg-[#141516]`) or `hover:text-white` without a solid fill under it.
- Coloured text: `text-red-300`, `text-amber-300`, `text-blue-400`... turn into a dark shade of the same hue in light mode
  by themselves (`tailwind.config.js`). Tints (`bg-red-500/10`) and borders work in both as they are.
- Chart parts: `hsl(var(--line))` grid, `hsl(var(--ink-3))` ticks, `hsl(var(--chart-pale))` / `--chart-quiet` series.
- Overlays `bg-scrim`; floating panels `shadow-[0_16px_48px_var(--shade-50)]`; no `[color-scheme:dark]`.
- A part that must stay dark in light mode: put `data-theme="dark"` on it.
- No CSS of the form `[data-theme="light"] .thing`: it would reach into a dark sidebar inside a light page. Use a token
  (declared in both theme blocks) instead, as `.panel` does with `--panel-shadow`.

`tests/theme.test.js` fails on new dark-only colours.

Status colours are for status only: emerald = success/active, amber = warning/pending, red = error/destructive.
Never violet, purple, indigo or pink. Never a second accent. No coloured icon tiles (rainbow
`bg-xxx-500/10` squares behind icons): icons are neutral `text-ink-3`/`text-ink-4`.
No gradients, glows, blurred blobs, or decorative shadows on app screens. Depth = surface ladder + hairline.

## Type (Manrope; JetBrains Mono only for IDs, codes, keys, slugs)

| Use | Classes |
|---|---|
| Page title (one per screen, via `PageHeader`) | `text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink` |
| Section / panel title | `text-[14px] font-semibold text-ink` |
| Body | `text-[13.5px]`/`text-sm text-ink-2` |
| Meta, table headers, labels | `text-[12px]`–`text-[12.5px] text-ink-3` (labels `font-medium`) |
| Eyebrow | `.eyebrow` (11px, uppercase, tracking 0.06em, ink-3) |
| KPI value | `text-[26px] font-semibold tabular-nums` (use `StatCard`) |

No `text-3xl`+ inside the app (marketing only). No `font-extrabold`/`font-black`. Max two weights per
block (400/500/600). Numbers in tables and stats are `tabular-nums`.

## Shape and spacing

- Radius: buttons, inputs, chips `rounded-lg` (8px); panels, cards, dialogs `rounded-xl` (12px);
  pills `rounded-full`. Nothing else.
- 4px grid. Page padding via `<Page>`; gap between page regions 24px (`gap-6`); inside panels 20px
  (`p-5`); grid gaps 12px (`gap-3`).
- Two boxes deep at most: a panel may hold rows/lists, not panels holding panels holding cards.
- Density like Linear: rows 40-44px, buttons 32-36px, inputs 36px.

## The kit (`src/components/app/kit.jsx`) - use it, do not re-invent it

- `<Page width="wide|narrow|full">` page container (same edges everywhere).
- `<PageHeader title description actions eyebrow>{<PageTabs/>}</PageHeader>` - the only page heading.
  No hero banners, no icon-in-title, no gradient headers.
- `<PageTabs items value onChange>` - the only top-level tab style (underline). Items may have `count`
  and `to` (prefer `to`/query params so tabs deep-link).
- `<Segmented items value onChange>` - small switches (7D/30D, list/board, monthly/yearly).
- `<Section title description actions flush>` - every boxed region.
- `<StatCard label value hint trend icon to>` inside `<StatGrid>` - every KPI tile.
- `<EmptyState icon title body action>` - every empty list. Title says what is missing, body says what to do.
- `<StatusPill tone>` - every status chip (neutral/blue/green/amber/red).
- `<Toolbar>` - search left, filters/actions right, above every list.
- `<SearchInput value onChange placeholder size="sm|md">` - every list search box (onChange gets the string).
- `<Field label hint error required layout="stack|row">{control}</Field>` - every labelled form control
  (wires id/aria automatically; `row` = settings layout, label left, control right).
- `<NativeSelect>` - styled native select (plain onChange events). `fieldClass` styles any raw input.
- `<Pagination page pageSize total onPageChange onPageSizeChange>` - every list footer.
- `<FormDialog open onOpenChange title description onSubmit submitText submitting footerStart danger size>` -
  every create/edit dialog (scrollable body, Cancel + primary footer, Enter submits).
- `confirmAction({ title, description, confirmText, tone: "danger"|"default", typeToConfirm })` from
  `src/components/app/confirm.jsx` - returns a Promise<boolean>. **Never use `window.confirm()`.**
  Titles are questions naming the thing ("Delete 3 contacts?"), the description says what happens and
  whether it can be undone, the button repeats the verb ("Delete Contacts"). Use `typeToConfirm` only
  for irreversible, large-blast-radius actions (deleting an agency or sub-account).
- Primitives in `src/components/ui` (Button, Input, Select, Tabs, Dialog, Sheet, Table, Badge, Card)
  are already restyled; prefer them to hand-rolled equivalents. Button variants: `default`
  (primary, one per region), `outline` (secondary), `ghost` (tertiary), `destructive`.

## Interaction (Taste + Web Interface Guidelines)

- Every button/link/linked card answers hover; buttons press (`active:scale-[0.98]`, built into Button);
  linked cards use `.panel-hover` (lifts 2px). No tilt, no scroll-fade-ins, no parallax.
- Visible keyboard focus everywhere (`focus-visible:` ring; global `:focus-visible` outline exists).
  Never `outline-none` without a replacement.
- Never `transition-all`; list properties. Animate transform/opacity/colours only.
- Icon-only buttons have `aria-label`; decorative icons `aria-hidden="true"`.
- `<button>` for actions, `<Link>`/`<a>` for navigation, never `div onClick`.
- Loading text ends with `…` ("Loading…", "Saving…"). Use skeleton rows for lists over spinners where easy.
- Forms: visible labels (`htmlFor`), correct `type`/`autoComplete`, errors inline under the field,
  submit stays enabled until the request starts, spinner while it runs.
- Destructive actions confirm (dialog) or offer undo.
- Copy: Title Case buttons with a verb + object ("Add Contact", "Create Workflow"), second person,
  active voice, no hype ("blazing", "seamless", "powerful", "real-time" filler), numerals for counts.
  Errors say how to fix.

## Page anatomy

```
<Page>
  <PageHeader title="Contacts" description="…" actions={<Button>Add Contact</Button>}>
    <PageTabs items={…} value={tab} onChange={setTab} />
  </PageHeader>
  <StatGrid>…</StatGrid>            (only where numbers matter)
  <Section title="…" flush>
    <Toolbar className="px-5 py-3 border-b border-line">…</Toolbar>
    <table>…</table> | <EmptyState …/>
  </Section>
</Page>
```

Verify every screen with Playwright at 1440x900 (and a glance at 390 wide):
`bash C:/tmp/shots/shoot.sh <session> <path> <out.png> [wait]`.
