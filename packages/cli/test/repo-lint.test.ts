// The repository's house rules that a check can hold, rather than prose in AGENTS.md: each reads tracked files only
// (git ls-files), so it's quick and the same on every machine.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

function tracked(...pathspecs: string[]): string[] {
  const result = spawnSync('git', ['ls-files', '-z', '--', ...pathspecs], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`git ls-files: ${result.stderr}`)
  return result.stdout.split('\0').filter(Boolean).sort()
}

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** Each file's count of what `pattern` (global) matches, where it matches at all. */
function counts(files: string[], count: (text: string) => number): Record<string, number> {
  const found: Record<string, number> = {}
  for (const file of files) {
    const n = count(read(file))
    if (n) found[file] = n
  }
  return found
}

it('checks every project with `pnpm typecheck`: the root tsconfig.json references each', () => {
  // Shared settings other tsconfigs extend, not projects of their own.
  const BASES = ['tsconfig.json', 'extensions/tsconfig.json']
  const projects = tracked(':(glob)**/tsconfig.json').filter((path) => !BASES.includes(path)).map(dirname)
  const references = [...read('tsconfig.json').matchAll(/"path"\s*:\s*"([^"]+)"/g)].map((m) => m[1]!.replace(/\/$/, ''))
  expect(projects.filter((path) => !references.includes(path)), 'missing from tsconfig.json\'s references').toEqual([])
  expect(references.filter((path) => !projects.includes(path)), 'referenced without a tsconfig.json').toEqual([])
})

// `catch {}` and `.catch(() => {})` with no comment on the line or the one before it saying why the failure is expected
// and harmless (AGENTS.md). These files had them when the check came: fix one (surface the error, or say why
// not) and lower its count here; a file's count can't go up, nor a new file have any.
const SILENT_CATCHES: Record<string, number> = {
  'extensions/mcp-servers/src/config.ts': 1,
  'extensions/mcp-servers/src/connections.ts': 8,
  'extensions/mcp-servers/src/oauth.ts': 2,
  'extensions/mcp-servers/src/servers.ts': 2,
  'extensions/mcp-servers/src/store.ts': 2,
  'extensions/worktrees/src/daemon.ts': 3,
  'packages/app/src/dev-packages.ts': 1,
  'packages/app/src/main/ipc.ts': 1,
  'packages/app/src/main/layout-file.ts': 1,
  'packages/app/src/main/machines.ts': 1,
  'packages/app/src/main/pages.ts': 1,
  'packages/app/src/main/service.ts': 2,
  'packages/app/src/main/sign-in-callback.ts': 1,
  'packages/app/src/renderer/Shell.tsx': 1,
  'packages/app/src/renderer/client.ts': 2,
  'packages/app/src/renderer/fonts.ts': 1,
  'packages/app/src/renderer/image-cache.ts': 1,
  'packages/app/src/renderer/layout-text.tsx': 1,
  'packages/app/src/renderer/markdown-html.ts': 1,
  'packages/app/src/renderer/notifications.tsx': 1,
  'packages/app/src/renderer/settings/machines.tsx': 12,
  'packages/app/src/renderer/web-bridge.ts': 4,
  'packages/client/src/author-types.ts': 1,
  'packages/client/src/link.ts': 1,
  'packages/client/src/links.ts': 1,
  'packages/client/src/machines.ts': 1,
  'packages/client/src/ui-allowed.ts': 1,
  'packages/daemon/src/agent-settings.ts': 1,
  'packages/daemon/src/build.ts': 1,
  'packages/daemon/src/profile-host.ts': 1,
  'packages/daemon/src/relay.ts': 1,
  'packages/daemon/src/write-atomic.ts': 1,
  'packages/protocol/src/channels.ts': 1,
  'packages/settings/src/file-store.ts': 1,
}

it('swallows no error without a comment saying why', () => {
  const sources = tracked(...['packages/*/src', 'extensions/*/src', 'profiles', 'app/src', 'scripts'].flatMap((dir) => [`:(glob)${dir}/**/*.ts`, `:(glob)${dir}/**/*.tsx`]))
    .filter((path) => !/(^|\/)test\/|\.test\.tsx?$/.test(path))
  const SILENT = /\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)|\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g
  const COMMENT = /\/\/|\/\*/
  const found = counts(sources, (text) => text.split('\n').reduce((n, line, i, lines) =>
    n + (COMMENT.test(line) || COMMENT.test(lines[i - 1] ?? '') ? 0 : [...line.matchAll(SILENT)].length), 0))
  // Exact, so a fix lowers the baseline with it and the slack isn't spent on a new one.
  expect(found, 'a silent catch: surface the error, or comment why it\'s expected and harmless (then update SILENT_CATCHES if it was counted)').toEqual(SILENT_CATCHES)
})

// Selectable text is `superego-selectable` (packages/ui's styles.css; AGENTS.md), not a rule of its own.
// These had their own when the check came: move one to the class and lower its count here.
const RAW_USER_SELECT: Record<string, number> = {
  'packages/app/src/renderer/app.css': 3,
  'packages/app/src/renderer/blocks/blocks.css': 1,
  'packages/app/src/renderer/diffs/diffs.css': 1,
  'packages/app/src/renderer/images.css': 1,
}

it('starts no git in the background that may hold the index: a thread’s own git add or commit would fail on it', () => {
  // Those that never look at it, by name; any other, or one given its command, says GIT_OPTIONAL_LOCKS=0 (packages/daemon/src/git.ts).
  const without = /'(clone|config|log|ls-files|rev-parse|merge-base)'/
  const found = tracked(...['packages/*/src', 'extensions/*/src', 'profiles', 'app/src'].flatMap((dir) => [`:(glob)${dir}/**/*.ts`, `:(glob)${dir}/**/*.tsx`]))
    .filter((file) => !file.includes('/test/'))
    .flatMap((file) => [...readFileSync(join(ROOT, file), 'utf8').matchAll(/\b(?:execFile|spawn)(?:Sync)?\('git',[\s\S]{0,300}/g)]
      .filter(([call]) => !call.includes("GIT_OPTIONAL_LOCKS: '0'") && !without.test(call.split('\n')[0]!)).map(([call]) => `${file}: ${call.split('\n')[0]}`))
  expect(found).toEqual([])
})

it('makes text selectable with superego-selectable, not a user-select of its own', () => {
  const styles = tracked(':(glob)packages/**/*.css', ':(glob)extensions/**/*.css', ':(glob)app/**/*.css').filter((path) => path !== 'packages/ui/src/styles.css')
  const found = counts(styles, (text) => [...text.matchAll(/(?<![-\w])user-select\s*:\s*(?:text|all)\b/g)].length)
  expect(found, 'a raw user-select: use the superego-selectable class (then update RAW_USER_SELECT if it was counted)').toEqual(RAW_USER_SELECT)
})

it('keeps CHANGELOG.md in shape: Unreleased first, one line a note, upgrades first', () => {
  const lines = read('CHANGELOG.md').split('\n')
  const versions = lines.flatMap((line, i) => line.startsWith('## ') ? [i] : [])
  expect(lines[versions[0]!], 'the first section').toBe('## Unreleased')
  const unreleased = lines.slice(versions[0]! + 1, versions[1] ?? lines.length)
  expect(unreleased.filter((line) => line.trim() && !line.startsWith('- ') && !line.startsWith('### ')), 'Unreleased: a note is one line, starting "- "').toEqual([])
  // In each section (## or ###), an upgrade warning comes before the other notes.
  const late: string[] = []
  let noted = false
  for (const [i, line] of lines.entries()) {
    if (line.startsWith('#')) noted = false
    else if (line.startsWith('- **Upgrade:**')) { if (noted) late.push(`${i + 1}: ${line.slice(0, 80)}`) }
    else if (line.startsWith('- ')) noted = true
  }
  expect(late, 'an upgrade note after other notes in its section').toEqual([])
})

it('never runs ImageMagick\'s compare -subimage-search, which can run for hours', () => {
  const scripts = tracked('app/test', 'scripts', 'evals')
  expect(scripts.filter((path) => read(path).includes('-subimage-search'))).toEqual([])
})
