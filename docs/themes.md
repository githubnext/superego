# Themes

Pick a theme in Settings → Appearance. It's the window's whole look: backgrounds, text, lines, the accent, statuses,
machines' colours, code, diffs and the terminal. Each built-in theme has a light and a dark side, and the window
follows the system's appearance between them.

## Built in

| Theme | Light | Dark |
|---|---|---|
| Superego (the default) | macOS's greys | macOS's greys |
| GitHub | GitHub Light Default | GitHub Dark Default |
| Catppuccin | Latte | Mocha |
| Rosé Pine | Dawn | Rosé Pine |
| Zenbones | Zenbones Light | Zenbones Dark |

## How a theme becomes the window

Superego makes the window's colours from a few of the theme's, in OKLCH:

- the background: `ui.bg`, else the terminal's `bg`;
- text in the hue of `ui.fg` (else the terminal's `fg`), links from `ui.link` (else its blue), the accent from
  `accent` (else its blue);
- the sidebar, wells and fields as steps of lightness off the background, in its hue;
- statuses, machines' colours and diffs from the terminal's red, green, yellow, blue, magenta and cyan (diffs from
  `syntax.inserted` and `deleted` first);
- code from `syntax`.

Each colour is kept as the theme gives it where it reads, and darkened (or lightened) just enough where it doesn't, so
every theme keeps to WCAG AA:

| | At least |
|---|---|
| Text | 7:1 |
| Secondary and tertiary text, links, code, status words, machines' names | 4.5:1 |
| A field's edge, the accent, status marks | 3:1 |

A background too dark for a light theme (or too light for a dark one), or too saturated, is brought into range.
**Increase contrast** (Settings → Appearance, and on whenever the system's is) spreads text, lines and surfaces further
apart. The terminal's 16 colours, cursor and selection are the theme's as given.

## Import a theme

Settings → Appearance → Import theme… reads:

| File | Gives |
|---|---|
| VS Code colour theme (JSON, comments allowed) | code from its token colours; the terminal from `terminal.ansi*`, `editor.background`, `editor.foreground`, `terminalCursor.foreground`, `editor.selectionBackground`; the window (`ui`) from `editor.background`, `editor.foreground`, `textLink.foreground`, `button.foreground`; the accent from `button.background` |
| Ghostty theme (`palette = 0=#1d1f21`, `background = …`) | the terminal |
| iTerm2 preset (`.itermcolors`) | the terminal |
| Superego theme (below) | everything it sets |

It's chosen at once, listed under Imported, and removable with the Remove button under the picker. An imported theme is
light or dark: the other side stays Superego's.
The desktop app keeps imported themes in `~/.superego/themes/<id>.json`; a file you put there yourself is listed too,
and one that doesn't read says why under the picker. A browser keeps its imported themes itself.

## The format

```json
{
  "name": "Paper Ink",
  "appearance": "light",
  "syntax": { "keyword": "#7a3e9d", "string": "#2f6f3e", "comment": "#8a8a80" },
  "terminal": { "bg": "#fbfaf5", "fg": "#2b2b28", "red": "#b3261e" },
  "accent": "#2f5bd3"
}
```

`name` and `appearance` (`light` or `dark`) are required; a colour left out keeps Superego's. In `~/.superego/themes/`
the file name is the id (`paper-ink.json`). Colours are hex (`#rrggbb`, `#rgb`, with alpha too) or CSS colour functions
(`rgb()`, `oklch()`, `color(display-p3 …)`).

| | Roles |
|---|---|
| `syntax` | `keyword`, `string`, `number` (and booleans, null), `comment`, `function`, `type`, `tag`, `attribute`, `definition` (a variable where it's defined), `meta` (annotations), `inserted` and `deleted` (a diff's lines), `invalid` |
| `terminal` | `fg`, `bg`, `cursor`, `selection`, `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white`, and each of those eight as `bright-…` |
| `ui` | `bg` (the window's background), `fg` (its text), `link`, `accent-text` (text on the accent) |

## From extensions

An extension or profile adds themes with `superego.theme(theme)` in its UI half; they're listed under its name. See
[The UI half](../packages/cli/skill/ui.md#themes).
