// Writes Superego's generated colours (src/themes/derive.ts, from its grounds, accent, code colours and contrast) into styles.css's
// :root, so the window's first paint has them without a script. Run after changing the generator or its defaults:
// `pnpm --filter @superegotools/ui theme:css`. `--check` only says whether styles.css is in step (test/themes.test.ts too).
import { readFileSync, writeFileSync } from 'node:fs'
import { DEFAULTS, GENERATED_TOKENS } from '../src/themes/index.ts'

const file = new URL('../src/styles.css', import.meta.url)
const css = readFileSync(file, 'utf8')
const rootStart = css.indexOf(':root {')
const rootEnd = css.indexOf('\n}', rootStart)
if (rootStart < 0 || rootEnd < 0) throw new Error('styles.css: no :root { … } block')

const wanted = new Map<string, string>(GENERATED_TOKENS.map((token) => {
  const [light, dark] = DEFAULTS[token]!
  return [token, `light-dark(${light}, ${dark})`]
}))

let root = css.slice(rootStart, rootEnd)
const missing: string[] = []
for (const [token, value] of wanted) {
  const declaration = new RegExp(`(\\n\\s*${token}\\s*:\\s*)([^;]+)(;)`)
  if (!declaration.test(root)) { missing.push(token); continue }
  root = root.replace(declaration, (_, before: string, _old: string, after: string) => `${before}${value}${after}`)
}
if (missing.length) throw new Error(`styles.css's :root doesn't declare ${missing.join(', ')}`)

const next = css.slice(0, rootStart) + root + css.slice(rootEnd)
if (process.argv.includes('--check')) {
  if (next !== css) { console.error('styles.css is out of step with the generated colours: run `pnpm --filter @superegotools/ui theme:css`'); process.exit(1) }
  console.log('styles.css is in step.')
} else if (next === css) console.log('styles.css already in step.')
else { writeFileSync(file, next); console.log(`styles.css: ${wanted.size} colours written.`) }
