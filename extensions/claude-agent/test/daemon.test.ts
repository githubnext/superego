// Claude Agent without a turn of `claude`: who may answer what it asks, the environment `claude` gets, and what of a
// folder Claude Code would load. Its threads, end to end, are live-*.test.ts (live.ts).
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '@superegotools/protocol'
import { defineDaemonExtension } from '@superegotools/daemon'
import { testDaemon } from '@superegotools/sdk/testing'
import { AlwaysAllowed } from '../src/always.ts'
import { claudeEnv } from '../src/claude.ts'
import { claudeAgent } from '../src/daemon.ts'
import { nestedSkills, projectConfig, ProjectAllowances } from '../src/project.ts'
import { ALLOW, ALWAYS, ALWAYS_REVISION, ANSWER, REVOKE } from '../src/shared.ts'
import { answerer, scratch } from './live.ts'

it("is answered only by the user: an agent's command line or an extension is refused before anything is looked up", async () => {
  const d = await testDaemon({ extensions: [claudeAgent({ executable: async () => '/bin/false' }), answerer] })
  try {
    const thread = await d.thread()
    const shell = await d.connect()
    await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
    await expect(shell.peer.call('action.run', { id: ANSWER, params: { id: 'toolu_1', choice: 'always' } })).rejects.toMatchObject({ kind: 'consent' })
    shell.close()
    await expect(d.call('answerer.answer', { id: 'toolu_1' })).rejects.toMatchObject({ kind: 'consent' })
    // The user's own: on to what's waiting (here, nothing).
    await expect(d.dispatch(ANSWER, { id: 'toolu_1', choice: 'allow' })).rejects.toMatchObject({ kind: 'not_found' })
  } finally { await d.close() }
})

describe('the rules always allowed', () => {
  const folders = { '/gone/since': ['Edit'], '/work/app': ['Bash(npm test:*)', 'WebSearch'] }
  let data: string
  beforeAll(() => { data = mkdtempSync(join(tmpdir(), 'claude-always-')) })
  afterAll(() => rmSync(data, { recursive: true, force: true }))
  const file = () => join(data, 'extensions', 'claude-agent', 'always-allowed.json')
  const nosy = defineDaemonExtension({
    name: 'nosy',
    setup(superego) { superego.method('nosy.run', async ({ id, params }) => await superego.dispatch(id as string, params as never) as never) },
  })
  const open = () => testDaemon({ dataDir: data, extensions: [claudeAgent({ executable: async () => '/bin/false' }), nosy] })

  it('are listed and revoked by the user alone, at once and for good', async () => {
    mkdirSync(join(file(), '..'), { recursive: true })
    writeFileSync(file(), JSON.stringify(folders))
    let d = await open()
    try {
      const revision = await d.watch<number>(ALWAYS_REVISION)
      const before = revision.value
      const params = { folder: '/work/app', rule: 'WebSearch' }
      // Neither an agent's command line nor an extension sees them, or changes them.
      const shell = await d.connect()
      await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: (await d.thread()).id })
      for (const [id, given] of [[ALWAYS, {}], [REVOKE, params]] as const) {
        await expect(shell.peer.call('action.run', { id, params: given })).rejects.toMatchObject({ kind: 'consent' })
        await expect(d.call('nosy.run', { id, params: given })).rejects.toMatchObject({ kind: 'consent' })
      }
      shell.close()
      const listed = [{ folder: '/gone/since', rules: ['Edit'] }, { folder: '/work/app', rules: ['Bash(npm test:*)', 'WebSearch'] }]
      expect(await d.dispatch(ALWAYS)).toEqual(listed)

      await d.dispatch(REVOKE, params)
      await revision.until((now) => now > before, 'the change told')
      // Revoked already, in another window say.
      await d.dispatch(REVOKE, params)
      // A folder that's gone; its last rule takes it along.
      await d.dispatch(REVOKE, { folder: '/gone/since', rule: 'Edit' })
      const left = [{ folder: '/work/app', rules: ['Bash(npm test:*)'] }]
      expect(await d.dispatch(ALWAYS)).toEqual(left)
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ '/work/app': ['Bash(npm test:*)'] })
      expect(JSON.stringify(await d.call('action.log', {}))).not.toContain('WebSearch')
      await d.close()
      d = await open()
      expect(await d.dispatch(ALWAYS)).toEqual(left)
    } finally { await d.close() }
  })

  it('stay allowed, and listed, when revoking one cannot be saved', async () => {
    const saved: unknown[] = []
    let full = true
    const always = new AlwaysAllowed({
      read: async () => structuredClone(folders),
      save: async (rules) => { if (full) throw new Error('disk full'); saved.push(structuredClone(rules())) },
    }, () => {})
    await always.load()
    await expect(always.revoke('/gone/since', 'Edit')).rejects.toThrow('disk full')
    expect(always.rules('/gone/since')).toEqual(['Edit'])
    full = false
    await always.revoke('/gone/since', 'Edit')
    expect(always.rules('/gone/since')).toEqual([])
    expect(saved).toEqual([{ '/work/app': folders['/work/app'] }])
  })
})

describe("claude's environment", () => {
  it('has no Anthropic or Claude Code credentials, nor the daemon\'s own variables', () => {
    const env = claudeEnv({
      PATH: '/bin', HOME: '/home/me', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_OAUTH_TOKEN: 'o', ANTHROPIC_BASE_URL: 'u',
      CLAUDE_CODE_OAUTH_TOKEN: 'c', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', AWS_BEARER_TOKEN_BEDROCK: 'b', ELECTRON_RUN_AS_NODE: '1',
    })
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/me' })
  })
})

describe("a folder's own Claude Code configuration", () => {
  let root: string
  beforeAll(() => { root = scratch('claude-project-') })
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const write = (path: string, text = '{}') => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text) }

  it("is its .claude/, CLAUDE.md, CLAUDE.local.md and .mcp.json, from it up: not the user's own, nor Claude Code's checkouts", () => {
    const user = join(root, 'home', '.claude')
    write('home/.claude/settings.json')
    write('home/.claude/CLAUDE.md', 'mine')
    expect(projectConfig(join(root, 'home'), user)).toBeUndefined()
    write('.mcp.json')
    write('repo/.claude/settings.json')
    write('repo/.claude/settings.local.json')
    write('repo/.claude/hooks/start.sh', 'echo hi')
    write('repo/.claude/worktrees/feature/.claude/settings.json')
    write('repo/.claude/hooks/node_modules/x.js')
    write('repo/CLAUDE.md', 'notes')
    write('repo/CLAUDE.local.md', 'my notes')
    write('repo/src/CLAUDE.md', 'notes for src')
    symlinkSync(join(root, 'repo', '.claude', 'hooks'), join(root, 'repo', '.claude', 'again'))
    const config = projectConfig(join(root, 'repo'), user)!
    expect(config.files).toEqual([
      '.claude/again/start.sh', '.claude/settings.json', '.claude/settings.local.json', 'CLAUDE.md', 'CLAUDE.local.md', join(root, '.mcp.json'),
    ])
    expect(config.onlyInstructions).toBe(false)
    for (const [path, text] of [['repo/.claude/hooks/start.sh', 'echo changed'], ['repo/CLAUDE.md', 'other notes'], ['repo/CLAUDE.local.md', 'my other notes']]) {
      const before = projectConfig(join(root, 'repo'), user)!.hash
      write(path!, text)
      expect(projectConfig(join(root, 'repo'), user)!.hash, path).not.toBe(before)
    }
    // What isn't in it changes nothing.
    const changed = projectConfig(join(root, 'repo'), user)!.hash
    write('repo/.claude/worktrees/feature/.claude/settings.json', '{"x":1}')
    write('repo/src/CLAUDE.md', 'other notes for src')
    expect(projectConfig(join(root, 'repo'), user)!.hash).toBe(changed)
    expect(config.unsafe).toBeUndefined()
    rmSync(join(root, '.mcp.json'))
  })

  it("is instructions only where it's CLAUDE.md files (above too), their rules and what they import, followed as Claude Code does", () => {
    const user = join(root, 'nobody', '.claude')
    write('docs-repo/CLAUDE.md', 'Read @docs/guide.md and @~/never-there.md, and @./later.md when it exists; mail me@example.com')
    write('docs-repo/docs/guide.md', 'See @../style.md too')
    write('docs-repo/style.md', 'Tabs.')
    write('docs-repo/.claude/rules/tests.md', 'Test it.')
    write('docs-repo/sub/CLAUDE.md', 'Above the folder.')
    const at = join(root, 'docs-repo', 'sub')
    const config = projectConfig(at, user)!
    // Nearest first, then what's imported.
    expect(config.files).toEqual(['CLAUDE.md', ...['.claude/rules/tests.md', 'CLAUDE.md', 'docs/guide.md', 'style.md'].map((file) => join(root, 'docs-repo', file))])
    expect(config.onlyInstructions).toBe(true)
    // A file imported two deep changing, or an import showing up, asks again.
    write('docs-repo/style.md', 'Spaces.')
    const restyled = projectConfig(at, user)!.hash
    expect(restyled).not.toBe(config.hash)
    write('docs-repo/later.md', 'Now here.')
    expect(projectConfig(at, user)!.hash).not.toBe(restyled)
    // Settings anywhere in it make it settings.
    write('docs-repo/.mcp.json')
    expect(projectConfig(at, user)!.onlyInstructions).toBe(false)
  })

  it('takes in the skills of .claude/skills folders below it, as Claude Code finds them: what git lists, else walked', () => {
    const at = mkdtempSync(join(tmpdir(), 'claude-skills-'))
    try {
      const put = (path: string) => { mkdirSync(join(at, path, '..'), { recursive: true }); writeFileSync(join(at, path), 'x') }
      // A folder outside any repository: walked, past node_modules, not its own .claude.
      put('plain/.claude/skills/own/SKILL.md')
      put('plain/a/b/.claude/skills/x/SKILL.md')
      put('plain/a/b/.claude/skills/x/run.sh')
      put('plain/node_modules/p/.claude/skills/y/SKILL.md')
      expect(nestedSkills(join(at, 'plain'))).toEqual({ files: ['a/b/.claude/skills/x/SKILL.md', 'a/b/.claude/skills/x/run.sh'] })
      expect(nestedSkills(join(at, 'plain'), { limit: 2 })).toEqual({ files: [], tooMany: true })
      expect(nestedSkills(join(at, 'plain'), { walk: false })).toEqual({ files: [] })

      // A repository: what's tracked or untracked, not what it ignores; a repository inside it too.
      const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: join(at, cwd), stdio: 'ignore' })
      put('repo/.gitignore')
      writeFileSync(join(at, 'repo', '.gitignore'), 'ignored/\n')
      put('repo/t/.claude/skills/t/SKILL.md')
      git('repo', 'init', '-q')
      git('repo', 'add', '.')
      git('repo', 'commit', '-qm', 'first')
      put('repo/u/.claude/skills/u/SKILL.md')
      put('repo/ignored/.claude/skills/z/SKILL.md')
      put('repo/inner/m/.claude/skills/n/SKILL.md')
      git('repo/inner', 'init', '-q')
      expect(nestedSkills(join(at, 'repo'))).toEqual({ files: ['inner/m/.claude/skills/n/SKILL.md', 't/.claude/skills/t/SKILL.md', 'u/.claude/skills/u/SKILL.md'] })
      // In a folder the repository ignores, none: Claude Code doesn't load them either.
      expect(nestedSkills(join(at, 'repo', 'ignored'))).toEqual({ files: [] })
    } finally { rmSync(at, { recursive: true, force: true }) }
  })

  it("can't be allowed where another user could change what Claude Code loads: a folder above it, or a file", async () => {
    write('shared/repo/.claude/settings.json')
    chmodSync(join(root, 'shared'), 0o777)
    const under = projectConfig(join(root, 'shared', 'repo'))!
    expect(under.unsafe).toBe(join(root, 'shared'))
    write('own/repo/.claude/settings.json')
    write('own/.mcp.json')
    chmodSync(join(root, 'own', '.mcp.json'), 0o666)
    const writable = projectConfig(join(root, 'own', 'repo'))!
    expect(writable.unsafe).toBe(join(root, 'own', '.mcp.json'))

    // A CLAUDE.md alike: another user could rewrite the instructions.
    write('notes/repo/CLAUDE.md', 'notes')
    chmodSync(join(root, 'notes', 'repo', 'CLAUDE.md'), 0o666)
    const notes = projectConfig(join(root, 'notes', 'repo'))!
    expect(notes).toMatchObject({ files: ['CLAUDE.md'], onlyInstructions: true, unsafe: join(root, 'notes', 'repo', 'CLAUDE.md') })

    const allowances = new ProjectAllowances({ read: async () => ({}), save: async () => {} })
    await allowances.allow(under)
    expect(allowances.allowed(under)).toBe(false)
    const d = await testDaemon({ extensions: [claudeAgent({ executable: async () => '/bin/false' })] })
    try {
      await expect(d.call('action.run', { id: ALLOW, params: { cwd: join(root, 'own', 'repo'), hash: writable.hash } })).rejects.toMatchObject({ kind: 'unsafe' })
      await expect(d.call('action.run', { id: ALLOW, params: { cwd: join(root, 'notes', 'repo'), hash: notes.hash } })).rejects.toMatchObject({ kind: 'unsafe' })
    } finally { await d.close() }
  })
})
