// The skill's code, compiled: every ```ts and ```tsx block in its pages (skill/*.md) is type-checked against the stable
// surface ('superego', 'superego/ui', 'superego/testing'), as an author's profile is: against the author types, with
// the tsconfig `superego profile types` writes. A block that's a fragment of a setup says so in a comment just before
// it, `<!-- check: daemon -->` or `<!-- check: ui -->` (`superego` is then that half's API and the stable names are
// imported), or `<!-- check: skip -->` where it's deliberately partial. Anything after a `;` is added, in any mode:
// declarations of what the block takes as given (`<!-- check: module; declare const findOrder: … -->`). So the pages
// can't drift from the API. The published docs' pages (docs/*.md) are checked the same way, and their tables against
// what they describe: the blocks' limits and kinds, the bundled extensions, the names 'superego' exports.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { setUpProfileTypes } from '@superegotools/client/author-types'
import { paramsParser } from '@superegotools/protocol'
import { parseDo } from '../src/cli.ts'
import { sharedAuthorTypes } from './author-types.ts'

const SKILL = fileURLToPath(new URL('../skill/', import.meta.url))
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const DOCS = join(ROOT, 'docs')

/** What a fragment of each half is given: its half's API as `superego`, and the stable names it might use. */
const PRELUDES = {
  daemon: [
    `import { arr, bool, defineAction, defineDaemonExtension, defineExtension, defineTool, hook, int, lit, nullable, num, obj, opt, RpcError, section, spawnGroup, str, union, unknown } from 'superego'`,
    `import type { Block, DaemonApi, ExtensionAbout, Json, SpawnedGroup, ThreadInfo } from 'superego'`,
    `declare const superego: DaemonApi`,
    `type Build = { id: string; command: string; state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; at: number }`,
  ],
  ui: [
    `import { call, defineAction, defineUiExtension, has, Markdown, PaneMessage, parseWikilink, useDispatch, useMethod, usePlacement, useSelection, useValue, version } from 'superego/ui'`,
    `import type { MachineEntry, PaneProps, ThreadInfo, UiApi, ViewProps } from 'superego/ui'`,
    `declare const superego: UiApi`,
    `declare const machine: MachineEntry`,
    `type Build = { id: string; command: string; state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; at: number }`,
  ],
} as const

type Block = { line: number; lang: 'ts' | 'tsx'; code: string; mode: string; extra: string }

/** The guide's TypeScript blocks, each with the doc line its code starts on and how it's to be checked. */
export function blocksOf(markdown: string): Block[] {
  const lines = markdown.split('\n')
  const blocks: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*```(ts|tsx)\s*$/.exec(lines[i]!)
    if (!open) continue
    const start = i + 1
    let end = start
    while (end < lines.length && !/^\s*```\s*$/.test(lines[end]!)) end++
    let before = i - 1
    while (before >= 0 && !lines[before]!.trim()) before--
    const check = /^<!-- check: ([\s\S]*?) -->$/.exec(lines[before]?.trim() ?? '')
    const [mode = 'module', ...extra] = (check?.[1] ?? 'module').split(';')
    blocks.push({ line: start + 1, lang: open[1] as 'ts' | 'tsx', code: lines.slice(start, end).join('\n').replace(/^ {2}/gm, (m) => m), mode: mode.trim(), extra: extra.join(';') })
    i = end
  }
  return blocks
}

let dir: string
let types: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-docs-'))
  types = await sharedAuthorTypes()
}, 240_000)
afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

/** The pages whose blocks are checked, by their path from the repo's root: every page of the skill, and the docs'. */
const pages = async () => [
  ...(await readdir(SKILL)).filter((f) => f.endsWith('.md')).map((f) => `packages/cli/skill/${f}`),
  ...(await readdir(DOCS)).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
]

/** Each page's blocks, with the page they're from (its path from the repo's root). */
const pageBlocks = async () => (await Promise.all((await pages()).map(async (page) => blocksOf(await readFile(join(ROOT, page), 'utf8')).map((block) => ({ ...block, page }))))).flat()

it("finds the pages' blocks, each checked or skipped on purpose", async () => {
  const blocks = await pageBlocks()
  expect(blocks.filter((b) => b.page === 'packages/cli/skill/guide.md').length).toBeGreaterThan(5)
  expect(blocks.filter((b) => b.page.startsWith('docs/')).length).toBeGreaterThan(1)
  for (const block of blocks) expect(['module', 'daemon', 'ui', 'skip'], `the check at ${block.page}:${block.line}`).toContain(block.mode)
})

it("type-checks every TypeScript block in the skill and the docs against the stable surface", async () => {
  const blocks = (await pageBlocks()).filter((b) => b.mode !== 'skip')
  const offsets = new Map<string, { page: string; line: number; prelude: number }>()
  for (const block of blocks) {
    const name = `${block.page.replace(/\.md$/, '').replace(/[/.]/g, '-')}-${block.line}.${block.lang}`
    const given = block.extra.split(';').map((l) => l.trim()).filter(Boolean)
    const prelude = [...(block.mode === 'module' ? [] : PRELUDES[block.mode as 'daemon' | 'ui']), ...given]
    // A fragment is a module of its own too, so its names don't meet another block's.
    const head = [...prelude, 'export {}']
    offsets.set(name, { page: block.page, line: block.line, prelude: head.length })
    await writeFile(join(dir, name), `${head.join('\n')}\n${block.code}\n`)
  }
  setUpProfileTypes(dir, types)
  const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc')
  const output = await new Promise<string>((resolve) => {
    let out = ''
    const child = spawn(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json'), '--pretty', 'false'], { cwd: dir })
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('exit', () => resolve(out))
  })
  // Each error at the line of the page it's on.
  const errors = output.split('\n').filter((l) => /error TS/.test(l)).map((l) => {
    const at = /([\w-]+-\d+\.tsx?)\((\d+),(\d+)\): (.*)$/.exec(l)
    const block = at && offsets.get(at[1]!)
    return block ? `${block.page}:${block.line + Number(at![2]) - block.prelude - 1}: ${at![4]}` : l
  })
  expect(errors).toEqual([])
}, 180_000)

/** The words of a command line as a shell splits them: quotes kept together and taken off. */
function words(line: string): string[] {
  return [...line.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!)
}

/** Every `superego do <action> …` in the skill's pages (across a line break too), up to the end of its code. */
export function doCommands(markdown: string): { line: number; argv: string[] }[] {
  return [...markdown.matchAll(/superego\s+do\s+([a-z][\w-]*\.[\w.-]+)([^`\n#]*)/g)].map((m) => ({
    line: markdown.slice(0, m.index).split('\n').length,
    argv: [m[1]!, ...words(m[2]!).filter((w) => w !== '…' && w !== '...')],
  }))
}

it("gives the core's actions params they take", async () => {
  // The params of the core's released actions, as the daemon takes them.
  const actions = JSON.parse(await readFile(new URL('../../protocol/src/released-actions.json', import.meta.url), 'utf8')) as Record<string, Parameters<typeof paramsParser>[1] | null>
  const core = new Set(Object.keys(actions).map((id) => id.split('.')[0]))
  const pages = (await readdir(SKILL)).filter((f) => f.endsWith('.md'))
  const checked: string[] = []
  const wrong: string[] = []
  for (const page of pages) {
    for (const { line, argv } of doCommands(await readFile(join(SKILL, page), 'utf8'))) {
      const { id, params } = parseDo(argv)
      const at = `packages/cli/skill/${page}:${line}: ${id}`
      if (!(id! in actions)) {
        // Another extension's action is its own; a core one the generation didn't release is a typo.
        if (core.has(id!.split('.')[0])) wrong.push(`${at}: no such action`)
        continue
      }
      checked.push(at)
      try { paramsParser(id!, actions[id!] ?? undefined)(params) } catch (e) { wrong.push(`${at}: ${(e as Error).message}`) }
    }
  }
  expect(checked.length).toBeGreaterThan(3)
  expect(wrong).toEqual([])
})

it("names the core's actions' params in cli.md's table as they are", async () => {
  const actions = JSON.parse(await readFile(new URL('../../protocol/src/released-actions.json', import.meta.url), 'utf8')) as Record<string, { properties?: Record<string, unknown>; required?: string[] } | null>
  const rows = (await readFile(join(SKILL, 'cli.md'), 'utf8')).split('\n').filter((l) => l.startsWith('| `'))
  const wrong: string[] = []
  let checked = 0
  for (const row of rows) {
    // Each `id` `param param? param?=a\|b` pair in the row's first cell.
    for (const [, id, names] of row.split(' | ')[0]!.matchAll(/`([a-z][\w-]*\.[\w.-]+)` `([^`]*)`/g)) {
      const schema = actions[id!]
      if (schema === undefined) continue
      checked++
      const given = names!.split(/\s+/).filter(Boolean).map((n) => ({ name: n.replace(/[?=].*$/, ''), optional: /\?/.test(n) }))
      for (const { name, optional } of given) {
        if (!(name in (schema?.properties ?? {}))) wrong.push(`${id}: no param ${name}`)
        else if (!optional !== (schema?.required ?? []).includes(name)) wrong.push(`${id}: ${name} is ${optional ? 'required' : 'optional'}`)
      }
      for (const name of schema?.required ?? []) if (!given.some((g) => g.name === name)) wrong.push(`${id}: ${name} missing`)
    }
  }
  expect(checked).toBeGreaterThan(5)
  expect(wrong).toEqual([])
})

it('reads a `superego do` line as the command line would', () => {
  expect(doCommands("x `superego do pane.open --params '{\"thread\":\"t\",\"kind\":\"editor\"}'` y")).toEqual([
    { line: 1, argv: ['pane.open', '--params', '{"thread":"t","kind":"editor"}'] },
  ])
  expect(doCommands('`superego do\nthread.stop --thread <thread> …`')[0]!.argv).toEqual(['thread.stop', '--thread', '<thread>'])
})

/** The rows of the first Markdown table after `heading` (a line of the page), each as its cells. */
function tableAfter(markdown: string, heading: RegExp): string[][] {
  const lines = markdown.split('\n')
  let i = lines.findIndex((l) => heading.test(l))
  expect(i, `a heading ${heading}`).toBeGreaterThan(-1)
  while (i < lines.length && !lines[i]!.startsWith('|')) i++
  const rows: string[][] = []
  for (; i < lines.length && lines[i]!.startsWith('|'); i++) {
    if (/^\|[-|\s]+\|$/.test(lines[i]!)) continue
    rows.push(lines[i]!.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()))
  }
  return rows
}

it("gives docs/blocks.md's limits as BLOCK_LIMITS has them, and names every kind of block", async () => {
  const { BLOCK_LIMITS } = await import('@superegotools/protocol')
  const page = await readFile(join(DOCS, 'blocks.md'), 'utf8')
  // Each number in the limits' column, as a count: `16 KB` is 16,000.
  const given = tableAfter(page, /^## Limits/).slice(1).flatMap(([, limit]) =>
    [...limit!.matchAll(/(\d(?:[\d,]*\d)?)( KB)?/g)].map((m) => Number(m[1]!.replace(/,/g, '')) * (m[2] ? 1000 : 1)))
  expect(new Set(given)).toEqual(new Set(Object.values(BLOCK_LIMITS)))
  const source = await readFile(join(ROOT, 'packages/protocol/src/blocks.ts'), 'utf8')
  const kinds = [...source.matchAll(/type: lit\('([a-z]+)'\)/g)].map((m) => m[1]!)
  expect(kinds.length).toBeGreaterThan(15)
  const table = tableAfter(page, /^\| Kind \| Blocks \|/).map((row) => row[1]).join('\n')
  expect(kinds.filter((kind) => !new RegExp('`' + kind + '[ `]').test(table)), 'kinds docs/blocks.md leaves out').toEqual([])
})

it("lists every bundled extension in docs/development.md", async () => {
  const extensions = (await readdir(join(ROOT, 'extensions'), { withFileTypes: true }))
    .filter((e) => e.isDirectory() && existsSync(join(ROOT, 'extensions', e.name, 'package.json'))).map((e) => e.name).sort()
  const page = await readFile(join(DOCS, 'development.md'), 'utf8')
  const names = (heading: RegExp) => tableAfter(page, heading).slice(1).map(([name]) => /^`([\w-]+)`$/.exec(name!)?.[1]).sort()
  const bundled = names(/^The bundled extensions, in `extensions\/`/)
  expect(bundled).toEqual(extensions)
})

it("gives every bundled pane kind a row in bundled.md's table of what the agent can do in it", async () => {
  // The kinds the agent is told of: each bundled extension's (its `about`, in src/shared.ts), and the core's own
  // (core-extensions.ts), whose `panes` aren't an extension's file to import.
  const extensions = (await readdir(join(ROOT, 'extensions'))).filter((name) => existsSync(join(ROOT, 'extensions', name, 'src', 'shared.ts')))
  const kinds = new Set(['editor', 'thread'])
  for (const name of extensions) {
    const { about } = await import(join(ROOT, 'extensions', name, 'src', 'shared.ts')) as { about?: { panes?: Record<string, unknown> } }
    for (const kind of Object.keys(about?.panes ?? {})) kinds.add(kind)
  }
  expect(kinds.size).toBeGreaterThan(8)
  const page = await readFile(join(SKILL, 'bundled.md'), 'utf8')
  const listed = new Set(tableAfter(page, /^## Pane kinds, by capability/).slice(1).flatMap(([kind]) => [...kind!.matchAll(/`([\w-]+)`/g)].map((m) => m[1]!)))
  expect([...kinds].filter((kind) => !listed.has(kind)), 'kinds the table leaves out').toEqual([])
})

it("lists everything 'superego' exports in profiles.md", async () => {
  // A name listed that isn't exported fails the type check above; this is the other way round.
  const exported = Object.keys(await import('@superegotools/sdk')).sort()
  const page = await readFile(join(SKILL, 'profiles.md'), 'utf8')
  const block = /## What 'superego' exports\n+```ts\nimport \{([\s\S]*?)\} from 'superego'/.exec(page)?.[1]
  expect(block, "profiles.md's import of everything").toBeDefined()
  const listed = block!.replace(/\/\/.*$/gm, '').split(/[\s,]+/).filter(Boolean).sort()
  expect(listed).toEqual(exported)
})
