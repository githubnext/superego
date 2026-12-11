# Blocks

Blocks are UI as JSON, drawn by the window's own components. Agents draw them with `show_ui`, `ask_ui`, `open_ui` and
`update_ui` (the bundled `agent-ui` extension); a daemon half draws them in a data view (`superego.view`, see
[the window](../packages/cli/skill/window.md#data-only-views)). Same schema, checker and renderer for both; who drew
them decides what a button does.

## The blocks

`?` marks an optional field. Unknown fields are errors.

| Kind | Blocks |
|---|---|
| Display | `markdown {text}`, `callout {tone?: info\|warn\|success, title?, text}`, `code {code, language?, title?}`, `table {columns, rows}`, `image {src, alt?, caption?}`, `kv {items: [{label, value}]}` |
| Rows | `list {items: [{title, subtitle?, detail?, status?, thread?, buttons?}]}`: `status` is a thread's (`idle`, `working`, `done`, `blocked`, `error`); `thread` links a thread by its id |
| Layout | `stack {blocks}`, `row {blocks}` (side by side), `card {title?, blocks}`, `divider {}` |
| Inputs | `choice {options: [{label, value?, description?, preview?}], multiple?, style?: buttons\|list\|side, default?}`, `select`, `switch`, `text`, `textarea`, `number`, `slider`; each has an `id` (its key in the answer) and a `label?` |
| Tuning | `length {unit?, min?, max?, step?, stops?, default?}`, `color {swatches?, free?, default?}` (inputs too), `preview {html, id?, height?, width?}` or `{of, values?}`: see [Tuning a look](#tuning-a-look) |
| Actions | `buttons {buttons: [{id, label, style?: primary\|danger, action?, params?}]}` |
| Links | `open {label, kind, params?, title?}`: opens a pane beside the thread |
| HTML | `html {html, height?, width?, id?}`: a page of your own in a sandboxed frame; `width`, what it's drawn for, kept side by side |

- `image`'s `src`: a file in the thread's folder, a `data:` URL, or an `https:` URL (shown once the user clicks to load
  it).
- `html` has no network: inline everything. It gets theme variables (`--superego-text`, `--superego-accent`,
  `--superego-surface`, …) that follow light and dark.
- `'superego'` exports the types (`Block`, `ListItem`, `Button`, `Value`) and `blockErrors(blocks, use)`, the check.

## Tuning a look

For values best judged by eye (spacing, radius, type size, colour), an agent puts a few inputs beside a live
`preview`. Every change redraws the preview in place. The user also gets ↺ on each value, **Reset all**, and **Hold
for original** (press and hold, or hold Space on it) to compare against where the values started. Choose the values
that matter: a card (or the blocks outside any card) takes **at most four** lengths and colours, and more go in
another card.

**`length`** is a size with a unit (`px` unless `unit` says `rem`, `em`, `%`, `vh`, `vw`, `pt`, `ms`, `s` or `deg`),
drawn as a slider and a field. Its value is CSS-ready: `"20px"`. With `stops`, the slider moves through them (the
project's tokens) and the field still takes any number. A stop with a `label` names the token:

```json
{ "type": "length", "id": "pad", "label": "Padding", "default": 16,
  "stops": [{ "value": 8, "label": "space-2" }, { "value": 16, "label": "space-4" }, { "value": 24, "label": "space-5" }] }
```

Without stops it needs `max`. `min` defaults to 0, and `step` to the unit's (1 for `px`, 0.125 for `rem`).

**`color`** is picked from `swatches`: CSS colours, or custom properties by name (`--superego-machine-1`), each a string
or `{value, label?, color?}`. `color` draws a property the window doesn't know. With `free` (the default when there are
no swatches), a picker takes any colour as `#rrggbb`. The value is the swatch's `value` or the hex:

```json
{ "type": "color", "id": "accent", "label": "Accent", "swatches": ["--superego-accent", { "value": "--superego-machine-1", "label": "teal" }], "free": true }
```

**`preview`** is an HTML and CSS template, drawn in the same sandboxed frame as `html`, with no network. `{{id}}` is an
input's value as CSS (`20px`; a property's name as `var(--superego-machine-1)`; HTML-escaped), and each value is also
set as `--id` on the page's root. It's redrawn in place as the values change, so scripts don't run again: let CSS do
the work. Every `{{id}}` must be an input's id (or in the preview's `values`). It answers nothing:

```json
{ "type": "preview", "id": "card", "html": "<div style='padding:{{pad}};border-radius:12px;color:{{accent}}'>Offline seeds</div>" }
```

**`choice` with `style: "side"`** lays the options out as tiles side by side, each with its `preview` on top. An
option's preview can borrow another preview's template with `of` (its id), and fix some values with `values`, so
three looks need one template. Tiles keep the width their widest preview is drawn for, its `width` in px (a borrowed
template's; 240 where none says), as many to a row as fit and the rest under them, one to a row where even one
doesn't fit. A row does the same for a page in it (an `html` or a `preview`, or a card holding one):

```json
{ "type": "choice", "id": "look", "style": "side", "options": [
  { "label": "Quiet", "value": "quiet", "preview": { "type": "preview", "id": "card", "html": "<div style='padding:{{pad}}'>Card</div>", "values": { "pad": "8px" } } },
  { "label": "Roomy", "value": "roomy", "preview": { "type": "preview", "of": "card", "values": { "pad": "24px" } } }] }
```

`ask_ui` answers blocks that tune with more than the values: `changed` (the ids that moved from where they started)
and `tokens` (the labels of the stops and swatches the values sit on):

```json
{ "values": { "pad": "24px", "accent": "--superego-machine-1" }, "button": "submit", "changed": ["pad", "accent"], "tokens": { "pad": "space-5", "accent": "teal" } }
```

Answered, the transcript shows such a card compactly: the previews at the answer, and each value with what it was.

## Who can do what

| | An agent's | An extension's view |
|---|---|---|
| Display, rows, layout | yes | yes |
| A button | answers the question (`ask_ui`), or sends your next message (`show_ui`, a pane). `action` is refused | runs `action`, one of that extension's own actions, on its machine, with `params` |
| Inputs | their values go with every press | their values go into the action's params, by input id |
| Without buttons | inputs get a submit button; a lone single choice answers when picked | inputs need a button |
| `html` | `superego.reply(value)` and `superego.send(text)` propose an answer or a message, which the user confirms under the frame | display only |
| `open` | a pane of its thread | `thread` views only |
| `image` by path | a file of the thread's | `thread` views only; `window` views take `https:` and `data:` |

An agent's button never runs an action: its label comes from the model, which may be following injected text. To get
something done, ask with a button and act with the agent's own tools.

## Live data

An extension's view is one value on its machine: a live value, or a method the window calls again as the thread moves
on and after a button ran. To change what's shown, publish new blocks. Inputs keep what the user typed across redraws,
by `id`. An agent's `update_ui` replaces a pane's blocks, resetting its inputs.

## Limits

The window checks blocks before drawing and refuses a set that fails, showing its first error in place.

| | Limit |
|---|---|
| a line of text (a label, a cell, a title) | 2,000 characters |
| Markdown, code, an `html` page, a textarea's default | 100,000 characters |
| a list's rows | 500 |
| a table's rows / columns | 1,000 / 50 |
| a `kv`'s pairs | 100 |
| buttons in a block or on a row | 20 |
| a button's `params` | 16 KB of JSON, 16 deep |
| nesting | 8 deep |
| an image's `src` | 2,000,000 characters |
| a length's stops, a colour's swatches | 100 |
| lengths and colours in one card | 4 |
