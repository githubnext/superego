// The token tuner's model (playground/tuner-model.ts): it reads every token styles.css declares, and what it exports
// applies to the files as they are.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { colourTokens } from '../src/tokens.ts'
import { FILES, LITERALS, TOKEN, TOKENS, exportChanges, forSide, rewritten, type TokenValues } from '../playground/tuner-model.ts'

// Vitest leaves stylesheets out, ?raw too: the files as they are.
vi.mock('../src/styles.css?raw', () => ({ default: readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8') }))
vi.mock('../../app/src/renderer/app.css?raw', () => ({ default: readFileSync(new URL('../../app/src/renderer/app.css', import.meta.url), 'utf8') }))

const root = fileURLToPath(new URL('../../..', import.meta.url))
const applies = (patch: string) => execFileSync('git', ['apply', '--check', '-'], { cwd: root, input: patch, stdio: ['pipe', 'pipe', 'pipe'] })

it('reads every colour token, each side without light-dark()', () => {
  for (const name of Object.values(colourTokens).flatMap((group) => Object.keys(group))) expect(TOKEN.has(name), name).toBe(true)
  for (const token of TOKENS) for (const side of ['light', 'dark'] as const) expect(token.original[side]).not.toContain('light-dark(')
  expect(forSide('0 0 0 .5px light-dark(rgb(0 0 0 / .1), rgb(0 0 0 / .6)), 0 1px light-dark(#fff, #000)', 'dark')).toBe('0 0 0 .5px rgb(0 0 0 / .6), 0 1px #000')
})

it('exports hand-written tokens, generated ones and hard-coded values as a patch that applies', () => {
  const both = (value: string) => ({ light: value, dark: value })
  const values: TokenValues = {
    '--superego-bg': { light: '#fafafa' },
    '--superego-chrome': { dark: '#202022' },
    '--superego-muted': { light: '#555557' },
    '--superego-status-error': { light: '#e0302f' },
    '--superego-selected': { light: '#2626281a' },
    '--superego-diff-added-bg': { dark: '#30d15833' },
    '--superego-syntax-keyword': { dark: '#d19aff' },
    '--superego-terminal-red': { light: '#cc2222' },
    '--superego-accent': { light: '#c2410c' },
    '--superego-radius': both('10px'),
    '--superego-text-sm': both('calc(12.5px * var(--superego-text-scale))'),
    '--superego-card-edge': { dark: '0 0 0 .5px var(--superego-border), 0 1px 3px rgb(0 0 0 / .5)' },
    '--superego-shadow-float': { dark: '0 0 0 1px #000' },
  }
  const duration = LITERALS.find((l) => l.kind.id === 'duration')!
  const radius = LITERALS.find((l) => l.kind.id === 'radius')!
  const result = exportChanges(values, { [duration.key]: '.75s', [radius.key]: '13px' })
  expect(() => applies(result.patch)).not.toThrow()
  for (const file of ['ui/src/styles.css', 'app/src/renderer/app.css', 'ui/src/themes/superego.ts', 'ui/src/themes/derive.ts']) expect(result.patch).toContain(`+++ b/packages/${file}`)
  expect(result.patch).toMatch(/\+\s+'--superego-chrome': \{ step: \[-0\.047, -?0\.\d+\] \}/)
  expect(result.patch).toContain("+export const SUPEREGO_GROUNDS: Pair<Color> = ['#fafafa', '#1d1d1f']")
  expect(result.patch).toContain("+export const DEFAULT_ACCENT = '#c2410c'")
  expect(result.patch).toContain("+  '--superego-terminal-red': ['#cc2222', '#ff6961'],")
  expect(result.patch).toContain('+  --superego-card-edge: 0 0 0 .5px var(--superego-border), 0 1px 3px light-dark(rgb(0 0 0 / .06), rgb(0 0 0 / .5));')
  // Sides that differ in more than colours can't be one declaration: said, not written.
  expect(result.notes.some((n) => n.startsWith('--superego-shadow-float: light and dark differ'))).toBe(true)
  expect(result.patch).not.toContain('+  --superego-shadow-float')
  expect(result.css).toContain('--superego-radius: 10px;')
  expect(result.count).toBe(Object.keys(values).length + 2)
})

it('rewrites a hard-coded value only where it was', () => {
  const app = 'packages/app/src/renderer/app.css'
  const duration = LITERALS.find((l) => l.kind.id === 'duration' && l.occurrences.some((o) => o.file === app))!
  const files = rewritten({ [duration.key]: '.777s' })
  const count = (text: string, literal: string) => text.split(literal).length - 1
  const here = duration.occurrences.filter((o) => o.file === app).length
  expect(count(files[app], '.777s') - count(FILES[app], '.777s')).toBe(here)
})
