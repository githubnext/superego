// A lane's proof, read off its transcript (proof.ts): the checks it ran and how each last ended, stale once it edited
// after; the shots it showed or looked at; a check its report names that it never ran; and where that falls short.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo, Worktree } from 'superego'
import { callTool, say } from 'superego/testing'
import { checkLabel, editOf, failedFiles, isProse, proofOf, shortOf, shortOfRead, UNREADABLE, type EntryLike } from '../proof.ts'
import { toKnow } from '../board-nodes.tsx'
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
/** Whether a shell command changes files or the branch, cleanly or not. */
const editsFiles = (command: string) => editOf(command) !== undefined
/** Entries in the order given, stamped so: a helper's arguments are made before what it puts ahead of them. */
const inOrder = (...lists: EntryLike[][]) =>
  lists.flat().map((entry, i) => ({ ...entry, model: entry.model!.map((m) => ({ ...(m as object), timestamp: i + 1 })) }))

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
  const blindly = (command: string) => proofOf([...bash(command, { output: 'done' })]).checks[0]!.unknown === true
  expect(blindly('pnpm test 2>&1 | tail -20')).toBe(true)
  expect(blindly('set -o pipefail; pnpm test | tail')).toBe(false)
  expect(blindly('pnpm test || echo failed')).toBe(false)
  expect(blindly('pnpm test --reporter "a|b"')).toBe(false)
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
  expect(editOf('git rebase --continue')).toBe('resume')
  expect(editOf('git rebase --skip')).toBe('edit')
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

// What a project's guard, a test runner or the lane's tool says when a check never got going.
const GUARDED = "failed to load config from /w/vitest.config.ts\n\n⎯⎯⎯⎯⎯⎯⎯ Startup Error ⎯⎯⎯⎯⎯⎯⎯⎯\nError: Run the tests with `pnpm test [paths…]`, not vitest directly.\n    at file:///w/vitest.config.ts:12:9"
const VITEST_FAILED = (files: string[], tally = files.length) => [
  ...files.map((f) => ` FAIL  ${f} > does the thing`),
  ` Test Files  ${tally} failed | 12 passed (${tally + 12})`, `      Tests  ${files.length} failed | 80 passed (${files.length + 80})`,
].join('\n')

it("doesn't count a check that never got going as failed: refused by a guard, not installed, not found, nothing to run, stopped", () => {
  const passedAfter = (output: string, command = 'pnpm vitest run a.test.ts') => shortOf(proofOf([
    ...ran('edit', { path: 'a.ts' }), ...bash(command, { error: true, output }), ...bash('pnpm test a.test.ts'),
  ]))
  for (const output of [
    GUARDED,
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vitest' imported from /w/vitest.config.ts\n  code: 'ERR_MODULE_NOT_FOUND'",
    'sh: vitest: command not found\nCommand exited with code 127',
    'No test files found, exiting with code 1',
    'a.test.ts: refusing to run a check in the main checkout from an agent thread',
    ' ERR_PNPM_NO_SCRIPT  Missing script: test:unit',
    '<harness>\n[error] Command timed out after 120 seconds\n</harness>',
    '<harness>\n[error] Tool bash was interrupted and may have partially run\n</harness>',
  ]) expect(passedAfter(output), output).toEqual([])
  // Piped, so its status is the pipe's: its output says it never started all the same.
  expect(shortOf(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm vitest run a.test.ts | tail -5', { output: GUARDED }), ...bash('pnpm test a.test.ts')]))).toEqual([])
  // Only that: no check at all.
  expect(shortOf(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm vitest run a.test.ts', { error: true, output: GUARDED })])))
    .toEqual(['it edited files and ran no checks'])
  // One that ran and failed, saying something like it, failed.
  expect(passedAfter('FAIL b.test.ts\nError: Cannot find module "./b.ts"\n Test Files  1 failed (1)', 'pnpm test b.test.ts'))
    .toEqual(['`pnpm test b.test.ts` failed the last time it ran'])
  // Smoke failing on a missing package is a broken build, not one that never started.
  expect(shortOf(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm smoke', { error: true, output: "app smoke: Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x' imported from /w/out/main.js" })])))
    .toEqual(['`pnpm smoke` failed the last time it ran'])
})

it('lets a failure stand down for a later pass of the same check or one over more', () => {
  const short = (failed: string, passed: string, cwd = '') => shortOf(proofOf([
    ...ran('edit', { path: 'a.ts' }), ...bash(`${cwd}${failed}`, { error: true, output: '1 failed' }), ...bash(passed),
  ]))
  // More files, the folder they're in, the whole suite, the same files run another way round.
  expect(short('pnpm test a.test.ts b.test.ts', 'pnpm test c.test.ts b.test.ts a.test.ts')).toEqual([])
  expect(short('pnpm test packages/x/test/a.test.ts', 'pnpm test packages/x')).toEqual([])
  expect(short('pnpm test packages/x/test/a.test.ts', 'pnpm test ./packages/x/')).toEqual([])
  expect(short('pnpm test packages/x/test/a.test.ts', 'pnpm test')).toEqual([])
  expect(short('pnpm test -t "adds it" a.test.ts', 'pnpm test a.test.ts')).toEqual([])
  expect(short('pnpm exec vitest run a.test.ts', 'pnpm test a.test.ts')).toEqual([])
  expect(short('pnpm vitest run test/a.test.ts', 'pnpm test packages/app/test/a.test.ts', 'cd packages/app && ')).toEqual([])
  expect(short('for f in a; do pnpm test a.test.ts; done', 'pnpm test a.test.ts')).toEqual([])
  // Smoke, a type check or a lint: the project's one, whichever way it's run.
  expect(short('pnpm --filter app smoke', 'pnpm smoke')).toEqual([])
  expect(short('npx tsc --noEmit', 'pnpm typecheck')).toEqual([])
  // Not one over less, or narrowed by a name, another suite, another folder's, of another kind, or before it.
  expect(short('pnpm test a.test.ts b.test.ts', 'pnpm test b.test.ts')).toEqual(['`pnpm test a.test.ts b.test.ts` failed the last time it ran'])
  expect(short('pnpm test a.test.ts', 'pnpm test a.test.ts -t "adds it"')).toEqual(['`pnpm test a.test.ts` failed the last time it ran'])
  expect(short('pnpm test', 'pnpm test:perf')).toEqual(['`pnpm test` failed the last time it ran'])
  expect(short('pnpm test', 'pnpm test', 'cd packages/app && ')).toEqual(['`pnpm test` failed the last time it ran'])
  expect(short('pnpm test packages/x', 'pnpm test packages/x/test/a.test.ts')).toEqual(['`pnpm test packages/x` failed the last time it ran'])
  expect(short('pnpm test a.test.ts', 'pnpm typecheck')).toEqual(['`pnpm test a.test.ts` failed the last time it ran'])
  expect(shortOf(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm test'), ...bash('pnpm test a.test.ts', { error: true, output: '1 failed' })])))
    .toEqual(['`pnpm test a.test.ts` failed the last time it ran'])
})

it('lets a failure stand down where each test file it failed passed run again since, as a flaky one does alone', () => {
  const related = 'pnpm test:related src/a.ts src/b.ts'
  const short = (output: string, ...after: EntryLike[][]) =>
    shortOf(proofOf(inOrder(ran('edit', { path: 'src/a.ts' }), bash(related, { error: true, output }), ...after)))
  const failed = `\`${related}\` failed the last time it ran`
  expect(short(VITEST_FAILED(['test/flaky.test.ts']), bash('pnpm test test/flaky.test.ts'))).toEqual([])
  expect(short(VITEST_FAILED(['test/a.test.ts', 'test/b.test.ts']), bash('pnpm test test/a.test.ts'), bash('pnpm test test/b.test.ts'))).toEqual([])
  // Not while one of them hasn't, nor where it failed again.
  expect(short(VITEST_FAILED(['test/a.test.ts', 'test/b.test.ts']), bash('pnpm test test/a.test.ts'))).toEqual([failed])
  expect(short(VITEST_FAILED(['test/flaky.test.ts']), bash('pnpm test test/flaky.test.ts', { error: true, output: '1 failed' })))
    .toEqual([failed, '`pnpm test test/flaky.test.ts` failed the last time it ran'])
  // Nor where the output doesn't say which all of them are: cut short, or an error outside the tests.
  expect(short(VITEST_FAILED(['test/a.test.ts'], 2), bash('pnpm test test/a.test.ts'))).toEqual([failed])
  expect(short(`${VITEST_FAILED(['test/a.test.ts'])}\n      Errors  1 error`, bash('pnpm test test/a.test.ts'))).toEqual([failed])
  expect(short(' Test Files  1 failed | 3 passed (4)', bash('pnpm test test/a.test.ts'))).toEqual([failed])

  expect(failedFiles(VITEST_FAILED(['./test/a.test.ts', 'test/a.test.ts']).replace('2 failed', '1 failed'))).toEqual(['test/a.test.ts'])
  expect(failedFiles('FAIL src/a.test.ts (5 s)\nTest Suites: 1 failed, 3 passed, 4 total')).toEqual(['src/a.test.ts'])
  expect(failedFiles('FAILED tests/test_a.py::test_one - assert 1\nFAILED tests/test_a.py::test_two\n==== 2 failed, 8 passed in 0.4s ====')).toEqual(['tests/test_a.py'])
  expect(failedFiles('rspec ./spec/a_spec.rb:12 # A does it\n\n3 examples, 1 failure')).toEqual(['spec/a_spec.rb'])
  expect(failedFiles('bin/rails test test/models/a_test.rb:9\n\n12 runs, 30 assertions, 0 failures, 1 errors, 0 skips')).toEqual(['test/models/a_test.rb'])
  expect(failedFiles('1 failed')).toBeUndefined()
})

it("doesn't count changing only prose as an edit: a changelog, docs, Markdown, by tool or by shell", () => {
  for (const path of ['CHANGELOG.md', 'docs/explorations/a.html', 'README', 'packages/x/README.md', 'LICENSE', 'notes.txt', 'guide.rst', '/w/x/CHANGES']) expect(isProse(path), path).toBe(true)
  for (const path of ['src/a.ts', 'requirements.txt', 'CMakeLists.txt', 'package.json', 'src/docs.ts', '/w/x/docs/a.ts']) expect(isProse(path), path).toBe(false)
  const checked = (...after: EntryLike[][]) => shortOf(proofOf(inOrder(ran('edit', { path: 'src/a.ts' }), bash('pnpm typecheck'), ...after)))
  expect(checked(ran('edit', { path: 'CHANGELOG.md' }), ran('write', { path: 'docs/a.html' }), ran('edit', { path: 'README.md' }))).toEqual([])
  expect(checked(bash("sed -i '' 's/1.2/1.3/' CHANGELOG.md docs/a.md"), bash("cat >> CHANGELOG.md <<'EOF'\n- A line.\nEOF"), bash('git checkout -- README.md'))).toEqual([])
  expect(checked(bash("sed -i '' 's/1.2/1.3/' CHANGELOG.md src/a.ts"))).toEqual(['`pnpm typecheck` ran before its last edit'])
  expect(checked(ran('edit', { path: 'src/b.ts' }))).toEqual(['`pnpm typecheck` ran before its last edit'])
})

it("reads what a quote, a heredoc or a temporary folder holds as no edit, and a check by the line that runs it", () => {
  for (const command of [
    "node -e '\nconst f = (a) => a > b\nconsole.log(f(1))\n'",
    'ssh host "set -e\ncat > /srv/x.conf <<EOF\nx\nEOF\necho ok > done.txt"',
    "python3 -c \"\nopen('x').read() # a > b\n\"",
    'cd /tmp/review; git show HEAD:a.webp > old.webp && magick old.webp -resize x10 old.png',
    "echo \"it's > here\" # don't > there",
  ]) expect(editsFiles(command), command).toBe(false)
  expect(editsFiles('cd /tmp/x && cd /w/lane && echo x > src/a.ts')).toBe(true)
  expect(editsFiles("node -e 'x' > src/a.ts")).toBe(true)
  // A loop's or a subshell's words aren't the check's, and an `echo $?` after it says how it ended through the pipe.
  expect(checkLabel('(bin/check all; echo "exit=$?") 2>&1 | tail -30')).toBe('bin/check all')
  expect(checkLabel('time (app/test/look.sh /tmp/x draft 2>&1 | tail -15)')).toBe('app/test/look.sh /tmp/x draft')
  const echoed = (output: string) => proofOf([...ran('edit', { path: 'a.ts' }), ...bash('(bin/check all; echo "exit=$?") 2>&1 | tail -30', { output })]).checks[0]!
  expect(echoed('PASS a\nexit=0')).toMatchObject({ ok: true })
  expect(echoed('PASS a\nexit=0').unknown).toBeUndefined()
  expect(echoed('nope\nexit=1')).toMatchObject({ ok: false })
})

it('treats a rebase that went through, or stopped only on prose, as no edit, however its line ended', () => {
  const checked = (...after: EntryLike[][]) => shortOf(proofOf(inOrder(ran('edit', { path: 'src/a.ts' }), bash('pnpm typecheck'), ...after)))
  // Up to date, with "conflict" in the log it printed; in a line that failed for another reason.
  expect(checked(bash('git rebase main && git log --oneline -3', { output: 'Current branch x is up to date.\nabc Drop unused conflict reasons' }))).toEqual([])
  expect(checked(bash('git rebase main; git diff --stat main | grep nothing', { error: true, output: 'Successfully rebased and updated refs/heads/x.' }))).toEqual([])
  expect(checked(bash('git rebase main', { error: true, output: 'error: cannot rebase: You have unstaged changes.' }))).toEqual([])
  // Stopped on the changelog alone, resolved there and gone on with.
  const prose = 'Auto-merging CHANGELOG.md\nCONFLICT (content): Merge conflict in CHANGELOG.md\nerror: could not apply abc123... A'
  expect(checked(bash('git rebase main', { error: true, output: prose }), ran('edit', { path: 'CHANGELOG.md' }),
    bash('git add CHANGELOG.md && GIT_EDITOR=true git rebase --continue', { output: 'Successfully rebased and updated refs/heads/x.' }))).toEqual([])
  // On code: stale, from the stop on.
  const code = 'CONFLICT (content): Merge conflict in src/a.ts\nCONFLICT (content): Merge conflict in CHANGELOG.md\nerror: could not apply abc123... A'
  expect(checked(bash('git rebase main', { error: true, output: code }), bash('git add -A && git rebase --continue')))
    .toEqual(['`pnpm typecheck` ran before its last edit'])
})

it('says a report that says the tests pass when it ran none', () => {
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck')], 'Typecheck clean and the tests pass.').unrun).toEqual(['tests'])
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm test:related src/a.ts')], 'Tests pass.').unrun).toBeUndefined()
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck')], 'Added a test for it.').unrun).toBeUndefined()
})

it('requires smoke proof for smoke tests and commands with arguments', () => {
  const entries = bash('pnpm test packages/cli')
  for (const answer of ['Smoke tests passed.', 'pnpm smoke restart passed.', 'Tests and pnpm smoke panes restart passed.']) {
    expect(shortOf(proofOf(entries, answer)), answer).toEqual(['its report names smoke, which it never ran'])
  }
  expect(shortOf(proofOf(bash('pnpm smoke restart'), 'Smoke tests passed.'))).toEqual([])
  expect(proofOf([], 'pnpm smoke restart and pnpm test packages/cli passed.').unrun).toEqual(['smoke', 'tests'])
  expect(proofOf([], 'pnpm test packages/cli/smoke.test.ts passed.').unrun).toEqual(['tests'])
  expect(shortOf(proofOf(entries, 'Updated smoke tests. pnpm smoke restart was not run.'))).toEqual([])
})

it('distinguishes changes to checks and explicit omissions from claims in the same report', () => {
  const entries = [...ran('edit', { path: '.github/workflows/ci.yml' }), ...bash('pnpm test a.test.ts')]
  for (const answer of [
    'CI now runs the typecheck job alongside four test shards. Tests passed.',
    'Tests passed. Narrowed smoke selection. Full `pnpm smoke:remote` (workbox only): **NOT run**.',
    'I did not run the full remote smoke suite. Updated the lint script and look.sh.',
  ]) expect(shortOf(proofOf(entries, answer)), answer).toEqual([])
  expect(proofOf(entries, 'Typecheck passed and smoke was not run.').unrun).toEqual(['typecheck'])
  expect(proofOf(entries, 'Moved the typecheck job. Smoke passed.').unrun).toEqual(['smoke'])
  expect(proofOf(entries, 'Full smoke not run; `pnpm smoke panes` passed.').unrun).toEqual(['smoke'])
  expect(proofOf(entries, 'Ran `pnpm typecheck`, lint and look.sh.').unrun).toEqual(['typecheck', 'look.sh', 'lint'])
  expect(proofOf([], 'Typecheck, the tests and smoke pass.').unrun).toEqual(['typecheck', 'smoke', 'tests'])
})

it("doesn't take a check a report says wasn't run or needed for one it claims ran", () => {
  const unrun = (answer: string) => proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm test:related a.ts')], answer).unrun
  for (const answer of [
    "Tests pass. Lint isn't needed here.", 'Tests pass; no smoke: nothing in the app changed.', "Tests pass, but I didn't run smoke or look.sh.",
    'Tests pass, smoke skipped (no app change), typecheck not needed.', 'Tests pass. Smoke: not needed.',
  ]) expect(unrun(answer), answer).toBeUndefined()
  // A claim beside a negation still counts.
  expect(unrun('No failures: typecheck and the tests pass.')).toEqual(['typecheck'])
  expect(unrun("Tests pass and smoke passes, though lint isn't set up.")).toEqual(['smoke'])
})

// check:diff's output: each step's own, then a line for each.
const CHECK_DIFF = (steps: [string, number][], between = '') => [
  'check:diff: 3 files changed since main (ed3da008): app/src/a.ts, packages/x/src/b.ts, packages/x/test/b.test.ts',
  ...steps.flatMap(([step, exit]) => [`check:diff: $ ${step}`, between, `check:diff: ${exit ? `FAIL ${step} (exit ${exit})` : `pass ${step}`} (12s)`]),
  ...steps.map(([step, exit]) => `check:diff: ${exit ? `FAIL ${step} (exit ${exit})` : `pass ${step}`}`),
  steps.some(([, exit]) => exit) ? `check:diff: ${steps.filter(([, exit]) => exit).length} of ${steps.length} failed` : 'check:diff: all passed',
].join('\n')

it('reads a check that runs others (check:diff) as the checks it ran', () => {
  const all: [string, number][] = [['pnpm typecheck', 0], ['pnpm test packages/x/test/b.test.ts', 0], ['pnpm smoke panes', 0]]
  // Passed: it covers its typecheck, tests and smoke, so the earlier runs of each stand down, and the report names none
  // it never ran.
  const passed = proofOf([
    ...ran('edit', { path: 'a.ts' }), ...bash('pnpm typecheck'), ...bash('pnpm smoke panes', { error: true, output: 'smoke: panes failed' }),
    ...ran('edit', { path: 'a.ts' }), ...bash('pnpm check:diff 2>&1 | tail -20', { output: CHECK_DIFF(all) }),
  ], 'Typecheck, tests and smoke passed via check:diff.')
  expect(passed.checks).toEqual([expect.objectContaining({ command: 'pnpm check:diff', ok: true })])
  expect(passed.checks[0]!.unknown).toBeUndefined()
  expect(shortOf(passed)).toEqual([])
  // Failed: what failed, by its line, piped or not; the ones that passed still count as run.
  const failing: [string, number][] = [['pnpm typecheck', 0], ['pnpm test packages/x/test/b.test.ts', 0], ['pnpm smoke panes', 1]]
  for (const command of ['set -o pipefail; pnpm check:diff | tail -20', 'pnpm check:diff | tail -20']) {
    const failed = proofOf([...ran('edit', { path: 'a.ts' }), ...bash(command, { error: command.includes('pipefail'), output: CHECK_DIFF(failing, ' FAIL  something') })], 'Typecheck and smoke ran.')
    expect(failed.checks, command).toEqual([expect.objectContaining({ command: 'pnpm check:diff', ok: false, last: 'check:diff: FAIL pnpm smoke panes (exit 1)' })])
    expect(shortOf(failed), command).toEqual(['`pnpm check:diff` failed the last time it ran'])
  }
  // And stands down for a later pass of what failed.
  expect(shortOf(proofOf([
    ...ran('edit', { path: 'a.ts' }), ...bash('pnpm check:diff', { error: true, output: CHECK_DIFF(failing) }), ...bash('pnpm smoke panes'),
  ]))).toEqual([])
  // A pass doesn't cover what it didn't run: an earlier lint before the last edit is still stale.
  expect(shortOf(proofOf([
    ...bash('pnpm lint'), ...ran('edit', { path: 'a.ts' }), ...bash('pnpm check:diff', { output: CHECK_DIFF(all) }),
  ], 'Smoke passed.'))).toEqual(['`pnpm lint` ran before its last edit'])
  // Its report names smoke where check:diff ran none.
  expect(proofOf([...ran('edit', { path: 'a.ts' }), ...bash('pnpm check:diff', { output: CHECK_DIFF(all.slice(0, 2)) })], 'Smoke passed via check:diff.').unrun).toEqual(['smoke'])
})

it('counts a check that passed already (the same changes, rebased since) as passed, piped or not', () => {
  const already = (step: string) => `${step}: passed already at 1a2b3c4d (3m ago, the same changes, rebased onto main since); --force to run it again`
  const steps: [string, number][] = [['pnpm typecheck', 0], ['pnpm test packages/x/test/b.test.ts', 0]]
  for (const [command, output] of [
    ['pnpm check:diff 2>&1 | tail -20', CHECK_DIFF(steps, already('pnpm typecheck'))],
    ['pnpm test packages/x/test/b.test.ts 2>&1 | tail -5', already('pnpm test packages/x/test/b.test.ts')],
  ]) {
    const proof = proofOf([...ran('edit', { path: 'a.ts' }), ...bash('git rebase main', { output: 'Successfully rebased' }), ...bash(command!, { output })])
    expect(proof.checks, command).toEqual([expect.objectContaining({ ok: true })])
    expect(shortOf(proof), command).toEqual([])
  }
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
  await t.parent.send(fix.id, 'Fix the totals', { from: lead.id })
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
