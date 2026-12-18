# UI catalog

Every atomic piece Superego draws from: the components in `packages/ui/src`, the CSS-only atoms in
`packages/ui/src/styles.css` and `packages/app/src/renderer/app.css`, and the tokens they share
(`packages/ui/src/tokens.ts`, `packages/ui/src/themes`). Findings first, the inventory after.

To dial the values in by eye, run the playground (`pnpm ui:playground`) and open **`/tuner.html`**: every token and
hard-coded value below, light and dark side by side on these components, with a patch to export.

Counts are from `rg` over `packages/` and `extensions/` (excluding `packages/ui` itself and the playground), taken
at `03604d2f`. "Uses" counts JSX elements or class names in `.tsx`/`.ts`; "files" the files they're in. Hard-coded
tallies count declarations in styles.css (outside `:root`) and app.css.

## Aligned

Most of the findings below are now fixed. The rest are listed under "Still open".

- **Corners** follow one scale: `--superego-radius-xs` 4 (badges, chips, inline code, keycaps), `-sm` 6 (small
  controls, rows), `--superego-radius` 8 (rows, fields, wells; the 7, 9 and 10px ones), `-lg` 14 (menus, popovers,
  the hover card, bubbles, notices; was 16), `-xl` 18 (dialogs, alerts, the composer). Phone-only (iOS) corners and
  the geometric ones (2–3px tracks, 50%, pills) keep theirs.
- **Durations** are `--superego-duration-fast` .12s (everything from .1 to .16), `--superego-duration` .2s (.2, .25)
  and `--superego-duration-slow` .4s (sheets, the drawer, the phone's dialog sheet: .35–.45). Press feedback (.08s),
  the bundle's choreography, loops and spinners keep their own.
- **Type**: every `calc(12px …)`, `calc(11px …)`, `calc(13px …)` is its token; the off-scale 10.5 and 11.5px are
  `--superego-text-xs` (a tool row's mono argument keeps its optical 11.5px); code blocks are `--superego-text-mono`.
- **Quiet icon buttons** are one variant: `IconButton variant="ghost"` (radius sm, muted glyph, the hover's fill on
  hover or while its menu is open). The title bar's actions, the ··· buttons, back and forward, the queued row's actions
  and the notification offer's ✕ all use it; bars 24px, rows 20px.
- **Badges** take `--superego-fill` and `1px 6px`; **pills** `2px 9px`; **key glyphs** are the sans at xs everywhere
  (menu hints, the composer's and pills' `kbd`); **small uppercase heads** are xs 600 muted; menu labels 600.
- **Floating surfaces**: menus and popovers draw `--superego-glass-edge` as the hover card does; dialogs and alerts
  share `--superego-shadow-modal`; every backdrop is `--superego-backdrop`.
- **Focus**: the title field and the thread sheet's field wear a field's ring (2px, outset); the inspect pill's button
  the window's.
- **Hairlines**: separators (`border-top`/`-bottom`/`-left`) are `--superego-line`; frames stay `--superego-border`.
- **Consolidated rules**: one rule for a shortcut's keys beside an action, pill or chip (six were two styles); one
  for the small uppercase heads (five); the title bar's two badges; the dialog's and alert's backdrops; Edit and Delete
  project's machine lists; the service and profile notices' actions.
- **Clean-up**: `--superego-space`, `--superego-rail` and `--superego-column-margin` are gone; fallbacks that said
  something else are gone; the text-body comment says 13.5; data-views.tsx no longer imports `Panel`.

Still open: highlighted rows (accent vs selected vs hover), row heights, `#fff` on danger buttons and thumbs, the
primary button's hand-written edge, `--superego-sidebar-bg`'s name, `--superego-status-working`/`-done` always being the
accent, and FontPicker vs the model picker. `Panel` has no call site in the repo but is part of the extension API
(`superego/ui`), so it stays.

## Findings: what to align first (as found at `03604d2f`)

1. **Durations have no token: 21 distinct values in app.css, two more in styles.css.** app.css has `.12s` ×30,
   `.2s` ×8, `.15s` ×6, `.45s` ×6, `.4s` ×4, `.1s` ×2, `.08s` ×2, `400ms` ×2, `.3s` ×2, one each of
   `.16s .25s .32s .36s .38s .5s`, and delays and loops (`0s` ×5, `1.4s` ×3, `1s`, `1.2s`, `1.6s`); styles.css has
   `.14s` ×6, `.1s` ×4, `.15s` ×2, `.25s`, `.35s`. The quick fades are `.08`, `.1`, `.12`, `.14`, `.15`, `.16`: one
   `--superego-duration-fast` (`.12s`) and one `-slow` (sheets and drawers at `.35`–`.45s`) would cover nearly all.
2. **Corner radii: two tokens, fourteen literals.** `--superego-radius` (8) and `--superego-radius-lg` (16) are used
   9 and 12 times in app.css, while literals are used about 135 times (besides `999px` ×20 and `50%` ×19): `4px` ×25, `6px` ×22, `5px` ×13, `8px` ×15,
   `10px` ×13, `14px` ×6, `18px` ×6, `20px` ×5, `22px` ×4, `12px` ×5, `7px` ×5, `9px` ×3, `2px` ×6, `3px`/`3.5px`/`16px`/`19px`/`26px`.
   Popups disagree most: menus and popovers 14, the hover card 12, tooltips 6, dialogs and alerts 18 (22 on a phone),
   the action sheet 14, the composer 20, completions `radius-lg - 4`. Rows: `.row` 6, list items and menu items 8,
   font- and model-picker items 4. A scale of `--superego-radius-sm` (4–5), `--superego-radius` (8),
   `--superego-radius-lg` (14–16) and `--superego-radius-xl` (18–20) plus `999px` for pills covers every one.
3. **Type sizes are re-spelled by hand.** `calc(12px * var(--superego-text-scale))` appears 18 times (16 in app.css,
   2 in styles.css: font-picker notes) though it *is* `--superego-text-sm`; `calc(13px * …)` 3 times (`text-ui`),
   `calc(11px * …)` twice (`text-xs`). Off-scale sizes: `10.5px` ×5 (dock action `kbd`, intent chip, settings group
   title), `11.5px` ×4 (`.row__arg`, `.turn-end`, pane-header button, diffs-wrap), `12.5px` ×2 (`.md pre`), `14`, `15`,
   `17`, `19`, `20px`. `--superego-text-mono` (12) duplicates `text-sm` and is used 4 times; `--superego-text-body` is
   13.5 though its comment still says "reading text at 15.5".
4. **Six quiet icon buttons, four sizes.** `.titlebar__action` 22px/radius 5, `.panes__close` 22/5,
   `.pane-toolbar__more-button` 26/round (it inherits the button's 999px), `.titlebar__more-button` 28/6,
   `.queued-row__action` 18/4, `.dock__action` 22/5. Each turns off the push button with `box-shadow: none;
   background: none` and adds its own hover. A `ghost` IconButton (24, radius 6, hover fill) would replace all six.
5. **Badges and chips: four small labels, four recipes.** `.titlebar__archived`/`__snoozed` (1px 6px, radius 4,
   `--superego-hover`, xs 500), `.model-picker__badge` (1px 5px, radius 4, `--superego-fill`, xs 500, line-height 1.3),
   `.intent-chip` (0 6px, radius 4, `--superego-fill`, 10.5px mono, 18px line), `.attachment` (3px 6px, radius 7,
   `color-mix(text 6%)`). Pills likewise: `.home-chip` (inset `line` ring), `.home-row__action` (accent 35% border),
   `.inspect-pill__done` (`fill`), `.dock__pill` (raised + float shadow), `.header__chip--menu` (radius 6). One
   `Badge` (fill, radius 4, xs 500) and one `Pill` (999px, quiet/outlined/raised) would do.
6. **Keys are drawn six ways.** `.superego-keycap` (17px cap, radius 4, sans 500 xs, the tooltip's ground lifted),
   `.hotkey-hint` (17px cap, radius 4, raised + control edge), `.ask-option__key` (22px, radius 5, inset `line`),
   and bare glyphs: `.superego-menu__hint` (xs mono, muted), `.dock__pill kbd` and `.inspect-pill__done kbd` (xs mono,
   faint), `.dock__action kbd` (10.5px sans, faint, opacity .8). Mono vs sans for the same glyphs (⌘⇧) is the first
   thing to pick.
7. **Small headers: five styles for one job.** Uppercase with `.04em` tracking: `.model-picker__heading` (xs 500
   muted), `.home-section__title` (xs 600 muted), `.settings__group-title` (10.5px 600 faint). Sentence case:
   `.superego-panel__header` (xs 600 muted), `.superego-menu__label` (xs 400 muted). Titles too:
   `.superego-dialog__title` is `calc(13px …)`, `.superego-alert__title` 15px, `.settings-section h2` `calc(13px …)`.
8. **Floating surfaces have three shadows and three glass edges.** `--superego-shadow-float` (0 16px 40px −10px)
   for menus, popovers, the hover card and completions; dialogs hand-write `0 28px 70px`; alerts `0 24px 64px −12px`.
   Edges: menus and popovers use a `1px solid light-dark(…)` border plus their own inset highlight, the hover card uses
   `--superego-glass-edge`, the composer (`.dock__box`) hand-writes a third. Backdrops: dialog `rgb(0 0 0 / .18)` in
   both modes, alert `light-dark(.18, .42)`, action sheet `.2`.
9. **Focus is shown four ways.** Buttons and links: 2px `--superego-ring` outline inset (−2px). Fields: 2px ring
   outline outset (1px). The title field, the thread sheet's field and the inspect pill: `box-shadow:
   var(--superego-focus)` (a 3px glow). Regions: `--superego-region-ring`. `--superego-focus`'s role says "a field's focus glow", but
   `.superego-field` doesn't use it.
10. **Highlighted and selected rows disagree.** Menu, model-picker and font-picker items light with the accent fill
    and `--superego-accent-text`; completions with `--superego-selected`; ask options with
    `--superego-hover`. Row heights: `.row` and `.queued-row` 26, `.superego-list-item` 28 (min), model-picker items
    `24 × scale`, font-picker items `26 × scale`, menu items and home rows by padding (≈ 28).

Smaller ones, each a line to fix:

- **Hard-coded white:** `.superego-button--danger` text `#ffffff` (not `--superego-accent-text`), the switch and slider
  thumbs, `.choice__mark::after`, `.intent-card__n`. Primary and danger buttons hand-write their edge
  (`0 0 0 .5px rgb(0 0 0 / .15), 0 1px 1.5px …`) where `--superego-control-edge` exists.
- **Two hairline colours:** `1px solid var(--superego-border)` ×29 (setting rows, notices, the New thread foot) vs
  `1px solid var(--superego-line)` ×13, though `--superego-line` says it's "every structural line". Widths `.5px`
  (×11) and `1px` both.
- **Unused tokens:** `--superego-space` (8, a duplicate of `space-2`), `--superego-rail`, `--superego-column-margin`.
  `--superego-text-title` is used once (setup.css).
- **Tokens that can't differ:** `--superego-status-working` and `--superego-status-done` are always the accent
  (derive.ts sets them to it).
- **Misnamed:** `--superego-sidebar-bg` colours dialog headers, the New thread foot and the editor's gutter; the
  sidebar uses `--superego-chrome`.
- **Fallbacks that say something else:** `var(--superego-radius, 6px)` (the token is 8),
  `var(--superego-status-blocked-text, var(--superego-status-blocked))` ×3 (the token always exists).
- **Near-duplicate components:** `FontPicker` and the model picker are the same popover list with different widths
  (300/340), row heights (26/24) and note classes. `Panel` has no call site; `ListItem` has two (the sidebar,
  blocks), while `.home-row`, `.row`, `.queued-row`, `.completions__item`, `.ask-option`, `.model-picker__item`,
  `.palette__list li` and the settings nav each draw a row of their own.
- **Gaps:** `6px` ×53 and `5px` ×11 beside `--superego-space-*` (4/8/12) about 70 times: the 4px grid has a half-step everywhere.
- **Control heights:** 22 ×13, 24 ×17, 26 ×22, 28 ×23 for things that sit in the same bars.

## Tokens

Declared in styles.css's `:root`; tokens.ts names the colours and their roles (no values). The generated ones (all
window, status, machine, diff and code colours) come from `themes/derive.ts` via
`pnpm --filter @superegotools/ui theme:css`; the terminal's from `themes/superego.ts` (`DEFAULTS`), kept in step by
`test/themes.test.ts`. Uses are `var(--token)` references across the repo.

| Group | Tokens | Values (light / dark) | Uses |
| --- | --- | --- | --- |
| Grounds | `bg` `sidebar-bg` `chrome` `ground` `surface` `pane-tab` `bubble` `raised` | `#fff`/`#1d1d1f` … steps of lightness off `bg` (derive.ts `SURFACES`) | bg 71, raised 51, surface 24, ground 11, sidebar-bg 7, pane-tab 7, chrome 4, bubble 4 |
| Lines | `line` `border` `field-edge` `track` | `#e3e3e6` `#d1d1d4` `#8a8a8c` `#d8d9db` / `#343436` `#444446` `#757577` `#48484a` | border 74, line 70, field-edge 4, track 4 |
| Tints | `fill` `hover` `selected` `code-chip` | text at 4–8% alpha | hover 87, fill 38, selected 24, code-chip 4 |
| Text | `text` `chrome-text` `muted` `faint` | contrast 15/7/4.5 on bg | muted 354, text 222, faint 184, chrome-text 1 |
| Accent | `accent` `accent-text` `link` `ring` | `#1453ad`/`#2f67ba`; ring = accent | accent 118, link 29, ring 25, accent-text 8 |
| Controls | `control` `control-active` `field-bg` | `#fff`/`#5a5a5d` … | 3, 3, 4 |
| Edges & shadows | `card-edge` `control-edge` `region-ring` `focus` `shadow-float` `glass` `glass-edge` `glass-blur` | shadow lists with light-dark() inside | card-edge 21, glass-blur 14, control-edge 13, glass 9, shadow-float 8, glass-edge 6, focus 5, region-ring 3 |
| Status | `status-working` `-done` `-blocked` `-blocked-text` `-error` `-error-text` `-success` `-idle` | accent, orange, red, green | error 60, error-text 34, blocked 22, blocked-text 20, success 7 |
| Machines | `machine-1` … `machine-8` | teal, violet, orange, green, rose, blue, ochre, brown | through `machineColour()` (machine.tsx) |
| Diffs | `diff-added` `-removed` and their `-bg`, `-text`, `-edit-*-bg`, `-fence-*-bg` | green and red, tints at 9–18% | 1–3 each |
| Code | `syntax-*` (13 roles) | One Light / Material-ish | read by code-highlight.ts, not CSS |
| Terminal | `terminal-fg` `-bg` `-cursor` `-selection` + 16 ANSI | hand-picked (superego.ts) | read by extensions/terminal |
| Type | `text-xs` 11, `-sm` 12, `-ui` 13, `-body` 13.5, `-mono` 12, `-title` 26 (× `text-scale`); `text-field`; `leading-ui` 1.45, `-body` 1.55 | | sm 201, xs 163, ui 52, body 12, mono 4, title 1 |
| Fonts | `font`, `mono` (and their `-fallback`s) | system UI / SF Mono stacks | mono 113, font 24 |
| Space | `space-1` … `-7`: 4 8 12 16 24 32 52 | | space-2 139, -3 84, -4 78, -1 35, -5 25, -6 6, -7 1 |
| Radii | `radius-xs` 4, `radius-sm` 6, `radius` 8, `radius-lg` 14, `radius-xl` 18, `window-radius` 16 | | |
| Motion | `duration-fast` .12s, `duration` .2s, `duration-slow` .4s | | |
| Modal | `shadow-modal`, `backdrop` | | dialogs, alerts, sheets |
| Layout | `column` 640, `sidebar` 232, `titlebar` 48 | | 2, 3, 3 |

## Components: `packages/ui/src`

Exported from `@superegotools/ui` (index.ts); extensions get them through the SDK.

| Component | What it is | Variants and states | Tokens | Used | Notes |
| --- | --- | --- | --- | --- | --- |
| `Button` (button.tsx) | A push button, `.superego-button` | `default`, `primary`, `danger`, `ghost`; `:active`, `:disabled`/`aria-disabled` (opacity .45), focus ring offset 1 on filled | control, control-active, control-edge, accent, accent-text, status-error, hover, text | 244 in 71 files: `extensions/mcp-servers/src/settings.tsx:40`, `packages/app/src/renderer/NewThread.tsx`, `thread-header.tsx` | pill (999px), 24px min-height, 3px 12px; danger hard-codes `#fff` text and the primary's edge |
| `IconButton` | Square `Button` with a glyph and a tooltip | as Button; `keys` → keycaps | as Button | 51 in 29 files: `extensions/mcp-servers/src/ui.tsx:224`, `settings.tsx:104` | 24px, round; the app's quiet icon buttons (finding 4) don't use it |
| `TextField` (field.tsx) | One-line input, `.superego-field` | placeholder, focus (2px ring outline), disabled, `aria-invalid` (no style) | field-bg, field-edge, muted, ring | 43 in 16 files: `extensions/mcp-servers/src/settings.tsx:169` | radius 7, inset shadow hard-coded |
| `Select` | Native select drawn as a pop-up button | grouped, `placeholder`, `nullLabel` | control, control-edge | 23 in 13 files: `extensions/mcp-servers/src/settings.tsx:248` | chevron is an SVG data URL in `#888`, not a token |
| `Switch` | On/off, `.superego-switch` | on, off, disabled (.5) | track, accent | 10 in 8 files: `extensions/github/src/ui.tsx:450` | thumb `#fff`; `.15s` transitions |
| `TextArea` (textarea.tsx) | Growing textarea, bare | `maxRows` | none (inherits) | 6 in 6 files: `extensions/schedules/src/form.tsx:93`, `settings/provider-form.tsx:47` | the composer styles it (`.composer .superego-textarea`) |
| `SegmentedControl` (segmented.tsx) | Toggle group, macOS's segmented | text or icon segments, pressed, disabled, hover | fill, hover, raised, muted, faint, text | 6 in 6 files: `extensions-view.tsx:176`, `extensions/schedules/src/form.tsx:118` | 24px items, its own pressed shadow (not control-edge) |
| `Slider` (slider.tsx) | Base UI slider, stepped ticks | stepped, disabled, focus on thumb, coarse pointer | track, accent, ring | 4 in 2 files: `blocks/blocks.tsx:375`, `:685` | thumb `#fff`; `step-slider` (app.css) wraps it with stop labels |
| `FontPicker` (font-picker.tsx) | Searchable font list in a popover | monospace filter, default, loading, error note | selected, accent, accent-text, muted | 1: `settings/controls.tsx:86` | twin of the model picker (findings); notes `calc(12px …)` |
| `Menu`, `ContextMenu` (menu.tsx) | Base UI menus: Popup, Item, CheckboxItem, RadioItem, Submenu, Separator, GroupLabel | highlighted (accent fill), disabled (.5), popup-open (hover), hint, check | glass, glass-blur, shadow-float, accent, accent-text, muted, line, text-ui/xs | Menu.Root 18 files, Menu.Item 52 uses: `extensions/git/src/ui.tsx:178`, `extensions/browser/src/toolbar.tsx:115`; ContextMenu 7 files: `extensions/files/src/ui.tsx:325` | radius 14, items 8; its own border and inset edge, not glass-edge |
| `Popover` (popover.tsx) | Anchored popup | side/align, `hover`, `tooltip` | as Menu | 7 in 7 files: `extensions/threads/src/ui.tsx:177`, `extensions/schedules/src/ui.tsx:140` | shares `.superego-menu`'s surface |
| `Tooltip`, `Keycaps`, `TooltipProvider` (tooltip.tsx) | Label or detail tip; shortcut caps | `label` (550ms), `detail` (100ms, multi-line), instant in a group | text, bg (inverted), text-sm, text-xs | 22 in 14 files: `extensions/github/src/ui.tsx:198`, `extensions/processes/src/ui.tsx:160`; plus every IconButton | radius 6; keycap ground derived with `oklch(from …)` |
| `HoverCard` (hover-card.tsx) | Look-only card on hover | side | glass, glass-edge, shadow-float, text-sm | 4 in 4 files: `sidebar/Sidebar.tsx:653`, `composer-box.tsx:374`, `extensions/threads/src/ui.tsx:217` | radius 12; the only popup on `glass-edge` |
| `Dialog` (dialog.tsx) | Framed dialog; a sheet on a phone | small 420, medium 640, large 880×640, `flush`, back, actions, footer, unsaved guard | bg, sidebar-bg, line, space-3/4 | 24 in 18 files: `extensions/mcp-servers/src/settings.tsx:185`, `NewProject.tsx`, `EditProject.tsx` | radius 18; shadow hand-written; backdrop `.18` in both modes |
| `ConfirmDialog`, `PromptDialog` (dialog.tsx) | Alerts: question, buttons; an action sheet on a phone | `tone` danger, busy, error, `alternative`, validation | bg/raised, muted, status-error-text, glass-blur | 1 each: `unsaved-files.tsx:177`, `extensions/github/src/ui.tsx:418` | radius 18 (22 phone); its own shadow and `light-dark` backdrop |
| `List`, `ListItem` (list.tsx) | Listbox of 28px rows | selected, hover, focus-visible, leading/trailing | hover, selected, radius, faint, text-xs | List 7 in 3 files, ListItem 11 in 2: `sidebar/Sidebar.tsx:487`, `blocks/blocks.tsx:192` | most app rows don't use it (findings) |
| `Panel` (panel.tsx) | Titled surface with header actions | — | muted, text-xs | **0** | unused; extensions' panes draw their own |
| `Glyph`, `StatusGlyph`, `StatusWord` (status.tsx) | A status's 1em mark; its word | 12 shapes, quiet, stale (no spin) | status-*, muted, faint, accent | Glyph 15 in 13 files, StatusGlyph 22 in 15, StatusWord 2: `thread-header.tsx:73`, `extensions/unread/src/ui.tsx:77` | spinner 1.6s |
| `MachineName`, `ColourSwatches` (machine.tsx) | A machine's name in its colour; the palette picker | 8 slots, chosen ring | machine-1…8, raised, text | 7 in 5 files: `machine-pick.tsx:35`, `thread-header.tsx:45`; swatches 1: `settings/machines.tsx:113` | colour set inline (`machineStyle`) |
| `ProviderMark` (provider.tsx) | A model provider's logo | 7 brands + sparkle | currentColor | 4 in 2 files: `extensions/threads/src/ui.tsx:182` | |
| `SuperegoMark` (superego-mark.tsx) | The logo | — | currentColor | 4 in 4 files: `sidebar/foot.tsx:110`, `thread-header.tsx:60` | |
| `NamedIcon` (named-icon.tsx) | Any Phosphor icon by name, lazily | fallback | currentColor | 1: `project-icon.tsx:52` | |
| icons.tsx | The Phosphor icons the app uses, re-exported | weight, size | currentColor | everywhere | |

## CSS-only atoms: `styles.css`

| Atom | What it is | Tokens | Notes |
| --- | --- | --- | --- |
| `.superego-swatch` | A machine colour's dot, 16px | raised, text | ring hard-codes `.15` alpha |
| `.superego-dialog__search` | A picker dialog's top field | line, faint | 15px calc |
| `.superego-action-sheet*` | iOS's action sheet | raised, glass-blur, line, accent, status-error | radius 14, 57px buttons, `.35s` spring |
| `.superego-layer`, z-indices | Layering: dialogs 50/51, sheets 60/61, layer 100 | | app.css adds 1–31, 200, 2000 |
| `:focus-visible` | 2px ring, inset | ring | see finding 9 |
| scrollbars | thin, no track | hard-coded alphas | |

## CSS-only atoms: `app.css`

| Atom | What it is | Variants and states | Tokens | Used | Notes |
| --- | --- | --- | --- | --- | --- |
| `.row` (tool row) | A tool call or activity line in the transcript, 26px | `__icon`, `__label` (`--quiet`), `__arg`/`__path` (mono 11.5), `__meta` (`--said`), `__failed`, `__chevron`, hover, `details[open]` | hover, muted, faint, mono, text-xs/sm, status-error | `tool-rows.tsx:38`, `transcript.tsx:411`, `extensions/browser/src/steps.tsx:177` (19 uses) | radius 6, negative margin; `.12s` chevron |
| `.stat--add/--del`, `.diff-size` | +N −N counts | `--core` (dotted), `--secondary` (.65) | diff-added/removed, muted | `marks.tsx` | |
| `.msg--user` | Your message's bubble | `--by`, focus (`region-ring`), `::after` keys | bubble, code-chip (re-derived inline with `oklch(from …)`), link | `transcript.tsx:581` | radius 14, 8px 13px |
| `.md` | Rendered Markdown | headings (1.35/1.2/1.07em), `code` (chip), `pre` (surface, 12.5px), blockquote, table, links, file links | text-body, leading-body, code-chip, surface, border, link, diff-fence-* | `Markdown.tsx` | code radius 4, pre radius 10 |
| `.notice` | A system message in the thread | `--inline`, `__actions`, `__held`, `__problem` | border, radius-lg, muted, status-error | `transcript.tsx:629` (3) | border not line |
| `.turn-end` | A turn's model · time · cost | | faint | `transcript.tsx` | 11.5px calc |
| `.thread-ref` | A link to a thread | hover underline | link | `thread-ref.tsx:62` | |
| `.dock__box`, `.composer`, `.dock__footer`, `.dock__action`, `.dock__pill` | The composer: glass box, footer actions, the jump pill | join (card above), dropping (dashed ring) | glass, glass-blur, line, faint, raised, shadow-float, text-body | `composer-box.tsx:281`, `composer-view.tsx:470`, `start-how.tsx:447` | radius 20; a third glass edge; kbd 10.5px |
| `.completions`, `__item` | The composer's @ and / list | active | raised, radius-lg, shadow-float, selected, muted, faint | `composer-box.tsx:206` (6) | item radius `radius-lg − 4` |
| `.queued-row` | A queued message above the composer | reached (region ring), `__action` | line, bg, faint, hover | `composer-view.tsx:151` | 26px, radius 8 |
| `.ask-option`, `__key` | An agent question's answers | active, picked, answered (.5) | hover, line, muted | `waiting.tsx:296` | key 22px, radius 5 |
| `.home-row`, `__action` | Home's rows and their pill action | hover | hover, muted, faint, accent | `Home.tsx:163` | |
| `.home-chip` | Home's filter chips | open | line, hover, text | `Home.tsx:128` (4) | inset ring |
| `.home-section__title` | Home's uppercase heads | | muted, faint, text-xs | `Home.tsx:135` (7) | |
| `.titlebar__*` | The title bar: crumb, seg, action, field, archived, snoozed, more | hover, on | hover, faint, muted, field-*, focus | `thread-header.tsx:79` (6), `snooze.tsx:306`, `overflow.tsx:392` | sizes 22/26/28 |
| `.header__chip`, `.thread-badge` | Chips and badges in a thread's header | `--menu`, `is-spelled` | hover, muted | `marks.tsx:21`, `profile-ui-notice.tsx:212` | |
| `.start-chip` | New thread's machine/model/profile chips | open | hover, text | `model-picker.tsx:152`, `profile-pick.tsx:54` (8) | (the other lane's) |
| `.model-picker__*` | The model picker: heading, badge, item, star, why, note | selected, highlighted, unavailable, signed-out | fill, muted, selected, accent, accent-text, status-blocked-text | `model-picker.tsx:159`, `:188`, `:235` | twin of FontPicker |
| `.intent-chip`, `.intent-card__*` | A change's groups and their files | | fill, muted, mono | `intents.tsx:213` | 10.5px mono; `#fff` number |
| `.attachment`, `.composer-item` | An attached file or image | `--chip` | text 6%, muted, faint | `marks.tsx:50` (13) | radius 7/5 |
| `.machine-dot`, `.tab-unsaved` | 8px and 6px dots | | muted / currentColor | `NewThread.tsx:405`, `pane-strip.tsx:29` | |
| `.pane-bar`, `.pane-header__button`, `.pane-toolbar__more-button`, `.panes__close` | A pane's bar and its controls | hover, keyboard | line, fill, selected, muted, link | `pane-header.tsx:33`, `:60`, `:170`, `panes.tsx:874` | 11.5px button; finding 4 |
| `.setting`, `.choices`/`.choice`, `.choice-preview`, `.theme-swatch`, `.step-slider`, `.color-field` | Settings' rows and controls | checked, disabled, previews | border, line, control, control-edge, accent | `about.tsx:38`, `themes.tsx:71`, `settings/controls.tsx:210`, `:257` | rows split by `border`; radio dot `#fff` |
| `.settings__nav`, `.settings__group-title`, `.settings__note` | Settings' side and its heads | active, hover | hover, selected, faint, muted | `SettingsView.tsx:163` | 10.5px heads |
| `.hotkey-hint` | A keycap at a control's corner while ⌘ is held | placed | raised, control-edge, text-xs | `hotkey-hints.tsx:154` | `.12s` scale-in |
| `.inspect-pill`, `.inspect-box`, `.inspect-sheet` | Inspect mode | hovered, failed | raised, card-edge, fill, selected, focus | `inspect.tsx:301` | `oklch()` per extension hue |

app.css's other blocks are layouts rather than atoms: `.app` (153 rules), `.settings` (130), `.new-thread` (65), `.panes`
(48), `.strip` (40), `.pane-mat` (31), `.thread-sheet` (30), `.bundle` (29), `.thread-draft` (28), `.palette` (17),
`.keymap` (14). The sidebar (`sidebar/*.css`), blocks, diffs and extensions have stylesheets of their own, not covered
here.

## The tuner

`packages/ui/playground/tuner.html` (with `tuner.tsx`, `tuner-model.ts`, `tuner-specimens.tsx`, `tuner.css`):

- Draws the components above, the package's live and app.css's as the app marks them up, once on a light side and
  once on a dark side, both updating as values change. Overlays are drawn still so both sides show them at once.
- Reads every token from styles.css itself, splits each `light-dark()` (however nested) into its light and dark value,
  and declares them again on each side's root, so `var()`s made of other tokens follow (`--superego-ring` follows
  `--superego-accent`).
- Colours get a picker (keeping their alpha) and a CSS field per side; lengths, type sizes and line heights a slider
  and a field; shadows, fonts and the rest a field.
- "Hard-coded: no token yet" lists every duration, radius, font size, border width and control height styles.css and
  app.css hard-code, grouped by value with its count: moving one rewrites every place it's used.
- Pointing at a token or a value outlines what it reaches (solid: as drawn; dashed: only in a state, such as hover or
  focus) and steps the rest back; each row lists the specimens it reaches.
- ↺ per value, Reset all, and holding Compare (or `\`) shows the original.
- Export: a patch (`git apply`) for styles.css and app.css, superego.ts (the terminal's) and derive.ts (the
  generator's inputs for the colours it makes: grounds, surface steps, contrast targets, tints, semantic and code
  colours, the accent), with notes for what has no input of its own; or the changes as CSS variables.
- Kept in localStorage. A dev page: nothing of it is in the app's bundle, and it adds no dependency.
