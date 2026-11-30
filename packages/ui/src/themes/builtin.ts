// The themes Superego comes with, besides its own (superego.ts): a few families, each a light and a dark theme, chosen
// for being whole looks rather than only code colours, each a mood the others aren't (crisp, pastel, warm, ink on
// paper), and readable as their authors made them (the generator, derive.ts, barely has to touch them). Code's roles
// come from each project's VS Code theme (or a TextMate one), read as an import would read it (import.ts's SCOPES);
// the terminal's from that theme's `terminal.ansi*` colours, else the project's own terminal palette. The window's
// ground, text and links (`ui`) are the VS Code theme's editor and link colours (Zenbones has none: its terminal's).
// The accent is the palette's own, the VS Code theme's buttons' where there's no other. Each one's source and licence
// is noted above it.
import type { Theme } from './format.ts'
import { superegoTheme } from './superego.ts'

export const BUILTIN_THEMES: readonly Theme[] = [
  // GitHub Light Default, primer/github-vscode-theme 6.3.5 (MIT). Its terminal yellow (#4d2d00) is a near-black brown,
  // which drew the window's ochre as black: Primer's own attention yellow (#9a6700) instead.
  {
    id: 'github-light', name: 'GitHub Light', appearance: 'light', accent: '#0969da',
    syntax: { keyword: '#cf222e', string: '#0a3069', number: '#0550ae', comment: '#6e7781', function: '#8250df', type: '#953800', tag: '#116329', attribute: '#0550ae', definition: '#1f2328', meta: '#cf222e', inserted: '#116329', deleted: '#82071e', invalid: '#82071e' },
    ui: { bg: '#ffffff', fg: '#1f2328', link: '#0969da' },
    terminal: { fg: '#1f2328', bg: '#ffffff', cursor: '#0969da', selection: '#0969da33', black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#9a6700', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781', 'bright-black': '#57606a', 'bright-red': '#a40e26', 'bright-green': '#1a7f37', 'bright-yellow': '#633c01', 'bright-blue': '#218bff', 'bright-magenta': '#a475f9', 'bright-cyan': '#3192aa', 'bright-white': '#8c959f' },
  },
  // GitHub Dark Default, primer/github-vscode-theme 6.3.5 (MIT)
  {
    id: 'github-dark', name: 'GitHub Dark', appearance: 'dark', accent: '#1f6feb',
    syntax: { keyword: '#ff7b72', string: '#a5d6ff', number: '#79c0ff', comment: '#8b949e', function: '#d2a8ff', type: '#ffa657', tag: '#7ee787', attribute: '#79c0ff', definition: '#e6edf3', meta: '#ff7b72', inserted: '#7ee787', deleted: '#ffa198', invalid: '#ffa198' },
    ui: { bg: '#0d1117', fg: '#e6edf3', link: '#2f81f7' },
    terminal: { fg: '#e6edf3', bg: '#0d1117', cursor: '#2f81f7', selection: '#388bfd66', black: '#484f58', red: '#ff7b72', green: '#3fb950', yellow: '#d29922', blue: '#58a6ff', magenta: '#bc8cff', cyan: '#39c5cf', white: '#b1bac4', 'bright-black': '#6e7681', 'bright-red': '#ffa198', 'bright-green': '#56d364', 'bright-yellow': '#e3b341', 'bright-blue': '#79c0ff', 'bright-magenta': '#d2a8ff', 'bright-cyan': '#56d4dd', 'bright-white': '#ffffff' },
  },
  // catppuccin/vscode 3.19.0 (MIT)
  {
    id: 'catppuccin-latte', name: 'Catppuccin Latte', appearance: 'light', accent: '#8839ef',
    syntax: { keyword: '#8839ef', string: '#40a02b', number: '#fe640b', comment: '#7c7f93', function: '#1e66f5', type: '#df8e1d', tag: '#1e66f5', attribute: '#df8e1d', definition: '#4c4f69', meta: '#fe640b', inserted: '#40a02b', deleted: '#d20f39', invalid: '#d20f39' },
    ui: { bg: '#eff1f5', fg: '#4c4f69', link: '#1e66f5', 'accent-text': '#dce0e8' },
    terminal: { fg: '#4c4f69', bg: '#eff1f5', cursor: '#dc8a78', selection: '#acb0be', black: '#5c5f77', red: '#d20f39', green: '#40a02b', yellow: '#df8e1d', blue: '#1e66f5', magenta: '#ea76cb', cyan: '#179299', white: '#acb0be', 'bright-black': '#6c6f85', 'bright-red': '#de293e', 'bright-green': '#49af3d', 'bright-yellow': '#eea02d', 'bright-blue': '#456eff', 'bright-magenta': '#fe85d8', 'bright-cyan': '#2d9fa8', 'bright-white': '#bcc0cc' },
  },
  // catppuccin/vscode 3.19.0 (MIT)
  {
    id: 'catppuccin-mocha', name: 'Catppuccin Mocha', appearance: 'dark', accent: '#cba6f7',
    syntax: { keyword: '#cba6f7', string: '#a6e3a1', number: '#fab387', comment: '#9399b2', function: '#89b4fa', type: '#f9e2af', tag: '#89b4fa', attribute: '#f9e2af', definition: '#cdd6f4', meta: '#fab387', inserted: '#a6e3a1', deleted: '#f38ba8', invalid: '#f38ba8' },
    ui: { bg: '#1e1e2e', fg: '#cdd6f4', link: '#89b4fa', 'accent-text': '#11111b' },
    terminal: { fg: '#cdd6f4', bg: '#1e1e2e', cursor: '#f5e0dc', selection: '#585b70', black: '#45475a', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#f5c2e7', cyan: '#94e2d5', white: '#a6adc8', 'bright-black': '#585b70', 'bright-red': '#f37799', 'bright-green': '#89d88b', 'bright-yellow': '#ebd391', 'bright-blue': '#74a8fc', 'bright-magenta': '#f2aede', 'bright-cyan': '#6bd7ca', 'bright-white': '#bac2de' },
  },
  // rose-pine/vscode 2.15.2 (MIT)
  {
    id: 'rose-pine-dawn', name: 'Rosé Pine Dawn', appearance: 'light', accent: '#286983',
    syntax: { keyword: '#286983', string: '#ea9d34', number: '#d7827e', comment: '#9893a5', function: '#d7827e', type: '#56949f', tag: '#56949f', attribute: '#907aa9', definition: '#575279', meta: '#286983', inserted: '#56949f', deleted: '#b4637a', invalid: '#b4637a' },
    ui: { bg: '#faf4ed', fg: '#575279', link: '#907aa9' },
    terminal: { fg: '#575279', bg: '#faf4ed', cursor: '#9893a5', selection: '#6e6a8614', black: '#f2e9e1', red: '#b4637a', green: '#286983', yellow: '#ea9d34', blue: '#56949f', magenta: '#907aa9', cyan: '#d7827e', white: '#575279', 'bright-black': '#797593', 'bright-red': '#b4637a', 'bright-green': '#286983', 'bright-yellow': '#ea9d34', 'bright-blue': '#56949f', 'bright-magenta': '#907aa9', 'bright-cyan': '#d7827e', 'bright-white': '#575279' },
  },
  // rose-pine/vscode 2.15.2 (MIT)
  {
    id: 'rose-pine', name: 'Rosé Pine', appearance: 'dark', accent: '#31748f',
    syntax: { keyword: '#31748f', string: '#f6c177', number: '#ebbcba', comment: '#6e6a86', function: '#ebbcba', type: '#9ccfd8', tag: '#9ccfd8', attribute: '#c4a7e7', definition: '#e0def4', meta: '#31748f', inserted: '#9ccfd8', deleted: '#eb6f92', invalid: '#eb6f92' },
    ui: { bg: '#191724', fg: '#e0def4', link: '#c4a7e7' },
    terminal: { fg: '#e0def4', bg: '#191724', cursor: '#6e6a86', selection: '#6e6a8633', black: '#26233a', red: '#eb6f92', green: '#31748f', yellow: '#f6c177', blue: '#9ccfd8', magenta: '#c4a7e7', cyan: '#ebbcba', white: '#e0def4', 'bright-black': '#908caa', 'bright-red': '#eb6f92', 'bright-green': '#31748f', 'bright-yellow': '#f6c177', 'bright-blue': '#9ccfd8', 'bright-magenta': '#c4a7e7', 'bright-cyan': '#ebbcba', 'bright-white': '#e0def4' },
  },
  // zenbones-theme/zenbones.nvim 8304d8d (MIT): the terminal's from extras/ghostty, code's from colors/zenbones.vim's groups
  // (Statement, String, Number, Comment, Function, Type, Special, Identifier, PreProc, Added, Removed, Error). Zenbones sets
  // keywords bold, and comments and strings italic, which our roles carry as colour only. No accent in the dark: its
  // blue (#6099c0) is taken, with dark text on it.
  {
    id: 'zenbones-light', name: 'Zenbones Light', appearance: 'light', accent: '#286486',
    syntax: { keyword: '#2c363c', string: '#556570', number: '#556570', comment: '#948985', function: '#2c363c', type: '#6a5549', tag: '#4f5e68', attribute: '#44525b', definition: '#44525b', meta: '#2c363c', inserted: '#4f6c31', deleted: '#a8334c', invalid: '#a8334c' },
    terminal: { fg: '#2c363c', bg: '#f0edec', cursor: '#2c363c', selection: '#cbd9e3', black: '#f0edec', red: '#a8334c', green: '#4f6c31', yellow: '#944927', blue: '#286486', magenta: '#88507d', cyan: '#3b8992', white: '#2c363c', 'bright-black': '#cfc1ba', 'bright-red': '#94253e', 'bright-green': '#3f5a22', 'bright-yellow': '#803d1c', 'bright-blue': '#1d5573', 'bright-magenta': '#7b3b70', 'bright-cyan': '#2b747c', 'bright-white': '#4f5e68' },
  },
  // zenbones-theme/zenbones.nvim 8304d8d (MIT): the terminal's from extras/ghostty, code's from colors/zenbones.vim's groups
  {
    id: 'zenbones-dark', name: 'Zenbones Dark', appearance: 'dark',
    syntax: { keyword: '#b4bdc3', string: '#868c91', number: '#868c91', comment: '#6e6763', function: '#b4bdc3', type: '#a1938c', tag: '#8d9499', attribute: '#979fa4', definition: '#979fa4', meta: '#b4bdc3', inserted: '#819b69', deleted: '#de6e7c', invalid: '#de6e7c' },
    terminal: { fg: '#b4bdc3', bg: '#1c1917', cursor: '#c4cacf', selection: '#3d4042', black: '#1c1917', red: '#de6e7c', green: '#819b69', yellow: '#b77e64', blue: '#6099c0', magenta: '#b279a7', cyan: '#66a5ad', white: '#b4bdc3', 'bright-black': '#403833', 'bright-red': '#e8838f', 'bright-green': '#8bae68', 'bright-yellow': '#d68c67', 'bright-blue': '#61abda', 'bright-magenta': '#cf86c1', 'bright-cyan': '#65b8c1', 'bright-white': '#888f94' },
  },
]

/** A theme family: one choice in Settings → Appearance, its light theme in light mode and its dark one in dark. */
export type ThemeFamily = { id: string; name: string; light: Theme; dark: Theme }

const builtin = (id: string) => BUILTIN_THEMES.find((theme) => theme.id === id)!

/** The families to choose from, Superego's first. */
export const THEME_FAMILIES: readonly ThemeFamily[] = [
  { id: 'superego', name: 'Superego', light: superegoTheme('light'), dark: superegoTheme('dark') },
  { id: 'github', name: 'GitHub', light: builtin('github-light'), dark: builtin('github-dark') },
  { id: 'catppuccin', name: 'Catppuccin', light: builtin('catppuccin-latte'), dark: builtin('catppuccin-mocha') },
  { id: 'rose-pine', name: 'Rosé Pine', light: builtin('rose-pine-dawn'), dark: builtin('rose-pine') },
  { id: 'zenbones', name: 'Zenbones', light: builtin('zenbones-light'), dark: builtin('zenbones-dark') },
]
