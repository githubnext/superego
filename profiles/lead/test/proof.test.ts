// A lane's proof, read off its transcript (proof.ts): the checks it ran and how each last ended, stale once it edited
// after; the shots it showed or looked at; a check its report names that it never ran; and where that falls short.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo, Worktree } from 'superego'
import { callTool, say } from 'superego/testing'
import { checkLabel, editOf, editsFiles, pipedBlind, proofOf, shortOf, shortOfRead, UNREADABLE, type EntryLike } from '../proof.ts'
import { toKnow } from '../board.tsx'
import { BOARD, PANE, type Board } from '../shared.ts'
import { git, leadTest } from './harness.ts'

const t = leadTest()

let at = 0
let ids = 0
/** A tool call and its result, as two entries. */
const ran = (name: string, args: Record<string, unknown>, { error = false, output = '' } = {}): EntryLike[] => {
  const id = `c${++ids}`
  return [
    { id: ++at, model: [{ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }], timestamp: at }] },
    { id: ++at, model: [{ role: 'toolResult', toolCallId: id, toolName: name, isError: error, content: [{ type: 'text', text: output }], timestamp: at }] },
  ]
}
const bash = (command: string, options?: { error?: boolean; output?: string }) => ran('bash', { command }, options)

it('names a check by its command, without what only wraps it', () => {
  expect(checkLabel('env -u ELECTRON_RUN_AS_NODE -u ELECTRON_RENDERER_URL pnpm smoke')).toBe('pnpm smoke')
  expect(checkLabel('cd app && timeout 600 test/look.sh /tmp/x lead\necho done')).toBe('test/look.sh /tmp/x lead')
  expect(checkLabel('CI=1 pnpm test packages/cli')).toBe('pnpm test packages/cli')
  expect(checkLabel('pnpm typecheck 2>&1 | tail -20')).toBe('pnpm typecheck')
  expect(checkLabel('pnpm test --reporter "a|b" | head')).toBe('pnpm test --reporter "a|b"')
  // Only the commands that run a check: not what leads up to it, nor a heredoc before it.
  expect(checkLabel("cd /x && python3 - <<'EOF'\nprint('a && b')\nEOF\npnpm test foo 2>&1 | tail -5")).toBe('pnpm test foo')
  expect(checkLabel('git add -A && pnpm typecheck && pnpm test:related a.ts; echo done')).toBe('pnpm typecheck && pnpm test:related a.ts')
  expect(checkLabel('env -u X pnpm showcase lead')).toBe('pnpm showcase lead')
  // No check: undefined.
  for (const command of ["python3 - <<'EOF'\nimport subprocess\nEOF", 'pnpm build', 'ls test/', 'git log -- test', 'pnpm vitest --help', 'node scripts/try.ts']) {
    expect(checkLabel(command), command).toBeUndefined()
  }
})

it("reads the checks a lane ran, each as it last ended, stale once it edited after; its shots; what its report names it didn't run", () => {
  const entries = [
    ...bash('pnpm typecheck', { error: true, output: 'src/a.ts(1,2): error TS2322\nCommand exited with code 2' }),
    ...ran('edit', { path: 'src/a.ts' }),
    ...bash('pnpm typecheck'),
    ...bash('git status'),
    ...bash('env -u X pnpm test packages/cli', { error: true, output: '1 failed' }),
    ...ran('show_images', { images: [{ path: '/tmp/look/a.png' }, { url: 'https://x.test/b.png' }] }),
    ...ran('read', { path: '/tmp/look/c.png' }),
    ...ran('read', { path: 'src/a.ts' }),
    ...bash('pnpm build'),
    ...bash("python3 - <<'EOF'\nraise SystemExit(1)\nEOF", { error: true }),
    ...ran('write', { path: 'src/b.ts' }),
  ]
  const proof = proofOf(entries, 'Typecheck, the tests and smoke pass.')
  expect(proof.checks.map(({ command, ok, stale, last }) => ({ command, ok, ...(stale ? { stale } : {}), ...(last ? { last } : {}) }))).toEqual([
    { command: 'pnpm typecheck', ok: true, stale: true },
    { command: 'pnpm test packages/cli', ok: false, stale: true, last: '1 failed' },
  ])
  expect(proof.shots).toEqual(['/tmp/look/a.png', '/tmp/look/c.png'])
  expect(proof.unrun).toEqual(['smoke'])
  expect(shortOf(proof)).toEqual([
    '`pnpm test packages/cli` failed the last time it ran',
    '`pnpm typecheck` ran before its last edit',
    'its report names smoke, which it never ran',
  ])
})

it('holds up for checks run after the last edit, and asks nothing of a lane that edited no code and names no check', () => {
  const proof = proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'), ...bash('pnpm smoke')], 'Typecheck and smoke pass.')
  expect(proof.checks.every((c) => c.ok && !c.stale)).toBe(true)
  expect(shortOf(proof)).toEqual([])
  // Prose alone: no check reads it, so none is asked for, and a changelog line after the checks leaves them standing.
  expect(shortOf(proofOf([...ran('write', { path: 'docs/a.md' })], 'Wrote the docs page.'))).toEqual([])
  expect(shortOf(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'), ...ran('edit', { path: 'CHANGELOG.md' })]))).toEqual([])
  expect(shortOf(proofOf([...bash('git log --oneline -3')], 'Nothing to change.'))).toEqual([])
  expect(shortOf(undefined)).toEqual([])
})

it('falls short for a lane that edited files and ran no checks, and for one whose proof can\'t be read', () => {
  expect(shortOf(proofOf([...ran('edit', { path: 'src/a.ts' })], 'Fixed it.'))).toEqual(['it edited files and ran no checks'])
  expect(shortOf(proofOf([...bash("sed -i '' 's/a/b/' src/a.ts")], 'Fixed it.'))).toEqual(['it edited files and ran no checks'])
  expect(shortOfRead(undefined)).toEqual([UNREADABLE])
  expect(shortOfRead(proofOf([...bash('pnpm test')]))).toEqual([])
})

it("reads a check piped into another command off its output, unless pipefail keeps its exit status", () => {
  expect(pipedBlind('pnpm test 2>&1 | tail -20')).toBe(true)
  expect(pipedBlind('set -o pipefail; pnpm test | tail')).toBe(false)
  expect(pipedBlind('pnpm test || echo failed')).toBe(false)
  expect(pipedBlind('pnpm test --reporter "a|b"')).toBe(false)
  const one = (output: string, command = 'pnpm test 2>&1 | tail -5') => proofOf([...ran('edit', { path: 'a.ts' }), ...bash(command, { output })]).checks[0]!
  expect(one(' Test Files  1 failed | 3 passed (4)\n      Tests  1 failed | 30 passed (31)')).toMatchObject({ ok: false, last: 'Tests  1 failed | 30 passed (31)' })
  expect(one('src/a.ts(1,2): error TS2322: nope')).toMatchObject({ ok: false })
  expect(one(' Test Files  4 passed (4)')).toEqual(expect.objectContaining({ ok: true }))
  expect(one(' Test Files  4 passed (4)').unknown).toBeUndefined()
  // Saying neither: unknown, and short.
  const blind = proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck | tail -3', { output: 'done' })])
  expect(blind.checks[0]).toMatchObject({ ok: true, unknown: true })
  expect(shortOf(blind)).toEqual(['`pnpm typecheck` was piped, so how it ended can\'t be told'])
  // pipefail: its exit status speaks, whatever the output.
  expect(one('done', 'set -o pipefail; pnpm test | tail -3')).toEqual(expect.not.objectContaining({ unknown: true }))
})

it('counts what changes files or the branch through bash as an edit, and a rebase followed by checks as fresh', () => {
  for (const command of [
    'git rebase main', 'cd ../x && git -C . rebase --continue', 'git merge feature', 'git cherry-pick abc123', 'git pull --rebase',
    "sed -i '' 's/a/b/' src/a.ts", 'perl -pi -e s/a/b/ a.ts', 'echo hi > src/a.ts', 'cat >> notes.ts <<EOF\nx\nEOF', 'git reset --hard HEAD~1',
    'git checkout -- src/a.ts', 'git stash pop', 'echo x | tee src/b.ts', 'git apply fix.patch',
  ]) expect(editsFiles(command), command).toBe(true)
  for (const command of [
    'git rebase --abort', 'git merge --abort', 'git status', 'git log | head', 'git commit -qm "a > b"', 'pnpm test > /tmp/out.txt 2>&1',
    'pnpm test 2>&1 >/dev/null', "echo 'a > b'", 'python3 - <<EOF\nif a > b:\n  print(1)\nEOF', 'git apply --check fix.patch',
    'git restore --staged a.ts', 'git checkout -b next', 'sed -n 1,5p a.ts', 'echo note >> NOTES.md',
  ]) expect(editsFiles(command), command).toBe(false)

  // Checks, then a clean rebase: they stand, as AGENTS.md asks no checks again after one.
  expect(editOf('git rebase main')).toBe('catch-up')
  expect(editOf('git rebase --continue')).toBe('edit')
  const clean = proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'), ...bash('git rebase main', { output: 'Successfully rebased and updated refs/heads/x.' })])
  expect(shortOf(clean)).toEqual([])
  // One that stopped on a conflict, resolved and gone on with: stale.
  const stale = proofOf([
    ...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'),
    ...bash('git rebase main', { error: true, output: 'CONFLICT (content): Merge conflict in a.ts\nerror: could not apply abc123... a' }),
  ])
  expect(shortOf(stale)).toEqual(['`pnpm typecheck` ran before its last edit'])
  expect(shortOf(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'), ...bash('git add a.ts && GIT_EDITOR=true git rebase --continue')])))
    .toEqual(['`pnpm typecheck` ran before its last edit'])
  // The house way: checks, a rebase, the checks again (the pass cache saying so, through a pipe): fresh.
  const fresh = proofOf([
    ...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'), ...bash('git rebase main'),
    ...bash('pnpm typecheck 2>&1 | tail -3', { output: 'typecheck: passed already' }),
  ])
  expect(fresh.checks).toEqual([expect.objectContaining({ command: 'pnpm typecheck', ok: true })])
  expect(fresh.checks[0]!.stale).toBeUndefined()
  expect(shortOf(fresh)).toEqual([])
})

it('lets a narrow check run before the last edit stand down for one of its kind that passed after it', () => {
  const proof = proofOf([
    ...ran('edit', { path: 'a.ts' }),
    ...bash('pnpm test packages/a/test/a.test.ts', { error: true, output: '1 failed' }),
    ...bash('pnpm typecheck'),
    ...ran('edit', { path: 'a.ts' }),
    ...bash('pnpm test packages/a/test/a.test.ts'),
    ...ran('edit', { path: 'b.ts' }),
    ...bash('pnpm test:related a.ts b.ts'),
  ])
  // The narrow runs stand down for test:related; the typecheck has none of its kind after the edit, so it's said.
  expect(proof.checks.map((c) => c.command)).toEqual(['pnpm typecheck', 'pnpm test:related a.ts b.ts'])
  expect(shortOf(proof)).toEqual(['`pnpm typecheck` ran before its last edit'])
  // A failure since the last edit stands, whatever else of its kind passed.
  const failed = proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm test a.test.ts', { error: true, output: '1 failed' }), ...bash('pnpm test b.test.ts')])
  expect(shortOf(failed)).toEqual(['`pnpm test a.test.ts` failed the last time it ran'])
})

it('says a report that says the tests pass when it ran none', () => {
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck')], 'Typecheck clean and the tests pass.').unrun).toEqual(['tests'])
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm test:related src/a.ts')], 'Tests pass.').unrun).toBeUndefined()
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck')], 'Added a test for it.').unrun).toBeUndefined()
})

it('counts what a report says is worth knowing: the list under a line that says so', () => {
  expect(toKnow('Done.\n\n**Worth knowing**\n- one\n- two\n\nThat is all.')).toBe(2)
  expect(toKnow('Some things you might not expect:\n1. a\n2. b\n3. c')).toBe(3)
  expect(toKnow('Done, nothing to add.\n- a list, but not of that')).toBe(0)
  expect(toKnow(undefined)).toBe(0)
})

it("keeps a lane's proof with its report on the board: chips for its checks, shots and what's worth knowing, opened to each", async () => {
  // The lane: a check, a shot it looked at, a commit, and its report.
  await t.up({ tickMs: 100 }, [
    callTool('bash', { command: 'pnpm typecheck' }),
    callTool('read', { path: 'shot.png' }),
    callTool('bash', { command: 'git add -A && git -c user.email=t@t -c user.name=t commit -qm fix' }),
    say('Fixed the totals.\n\nWorth knowing:\n- The CSV keeps its old header.\n- Totals round down.'),
  ])
  const root = t.repo()
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fix', private: true, scripts: { typecheck: 'true' } }))
  git(root, 'add', 'package.json')
  git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'scripts')
  const lead = await t.daemon!.thread(undefined, { cwd: root, title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const fix = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, cwd: root, title: 'Fix', options: { worktrees: true } })
  // A real PNG for it to look at, one pixel.
  const tree = fix.facts!.worktrees as Worktree
  writeFileSync(join(tree.path, 'shot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  await t.daemon!.send(fix.id, 'Fix the totals')
  await watched.until((b) => Boolean(b.reports.find((r) => r.id === fix.id)?.proof), 'its report, with its proof')
  const proof = watched.value.reports.find((r) => r.id === fix.id)!.proof!
  expect(proof.checks.map((c) => [c.command, c.ok, c.stale ?? false])).toEqual([['pnpm typecheck', true, false]])
  expect(proof.shots).toEqual(['shot.png'])

  const pane = await (await t.showBoard(lead)).render({ pane: { kind: PANE }, thread: lead.id })
  const row = () => [...pane.container.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes('Fix'))
  await t.window!.until(() => Boolean(row()?.querySelector('.lead-board__chips')), 'its chips')
  expect([...row()!.querySelectorAll('.lead-board__pchip')].map((c) => c.textContent)).toEqual(['1 check', '1 shot', '2 to know'])
  expect(row()!.querySelector('.lead-board__said')!.textContent).toMatch(/^Fixed the totals./)
  // Opened: the report whole, and its proof.
  row()!.querySelector<HTMLElement>('.lead-board__chips')!.click()
  await t.window!.until(() => Boolean(row()?.querySelector('.lead-board__proof')), 'its proof')
  expect(row()!.querySelector('.lead-board__inspect')!.textContent).toContain('Totals round down.')
  expect([...row()!.querySelectorAll('.lead-board__check')].map((c) => c.textContent)).toEqual(['pnpm typecheckpassed'])
  expect(row()!.querySelectorAll('.lead-board__shot')).toHaveLength(1)
}, 20_000)
