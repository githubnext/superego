// Themes: the format and its check, Superego's own and the built-in families, importing VS Code, Ghostty and iTerm2
// themes, the window's colours generated from a theme, and applying a light and a dark theme to the window.
export { SYNTAX_ROLES, TERMINAL_ROLES, checkTheme, isColor, themeProblems, type Appearance, type Color, type SyntaxRole, type TerminalRole, type Theme, type UiRole, UI_ROLES } from './format.ts'
export { DEFAULT_ACCENT, DEFAULT_CONTRAST, DEFAULT_THEME, DEFAULTS, superegoTheme } from './superego.ts'
export { GENERATED_TOKENS, SUPEREGO_GROUNDS, clampContrast, clampGround, contrastOf, generateTheme, type GenerateOptions, type GeneratedTheme, type GeneratedToken, type Palette } from './derive.ts'
export { contrastRatio, fitGamut, parseColour, toHex, type Oklch } from './oklch.ts'
export { BUILTIN_THEMES, THEME_FAMILIES, type ThemeFamily } from './builtin.ts'
export { THEMED_PROPERTIES, groundOf, themeStyle, windowAccent, windowColours, windowInputs, windowProblems, type WindowOptions } from './apply.ts'
export { SCOPES, fromGhostty, fromITerm, fromVsCode, importTheme, isLight, parseJsonc, type ImportedTheme } from './import.ts'
