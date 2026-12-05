// Screenshots of Settings → a machine → Remote & Access → Storage (run by `test/look.sh <dir> storage`): what the data
// folder holds (an archived thread's attachments and canvas images, a folder of no thread, a leftover worktree clean and
// one with uncommitted changes), a worktree's removal confirmed, and what removing old threads' files freed (the folder of
// no thread's: the archived thread's is too new);
// light and dark.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openApp } from './harness.mjs'

await openApp({ name: 'storage', timeout: 180_000 }, async (t) => {
  const { run, until } = t
  const home = process.env.SUPEREGO_HOME
  const call = (method, params = {}) => run(`window.superego.call('local', ${JSON.stringify(method)}, ${JSON.stringify(params)})`)
  const both = (name) => t.both(name, `document.querySelector('[data-section="storage"]')?.scrollIntoView({ block: 'end' })`)
  await t.resize(1100, 760)
  await until(`Boolean(document.querySelector('.app__empty'))`, 'the window')

  const active = (await call('thread.start', {})).id
  const archived = (await call('thread.start', {})).id
  await call('thread.archive', { thread: archived })
  const files = (dir, mb) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'photo.png'), Buffer.alloc(mb * 1024 * 1024, 7)) }
  files(join(home, 'attachments', active), 3)
  files(join(home, 'attachments', archived), 12)
  files(join(home, 'attachments', '9999'), 2)
  files(join(home, 'extensions', 'canvas', 'snapshots', archived), 6)
  // Worktrees no thread has: one clean, one with a change.
  const repo = mkdtempSync(join(tmpdir(), 'storage-look-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.email=look@example.com', '-c', 'user.name=look', '-C', repo, ...args])
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'hello\n')
  git('add', '.')
  git('commit', '-qm', 'first')
  for (const name of ['tidy-up-docs-3f2a1c', 'fix-the-flaky-test-9b81d0']) git('worktree', 'add', '-q', '-b', `superego/${name}`, join(home, 'worktrees', 'hamster-farm', name))
  writeFileSync(join(home, 'worktrees', 'hamster-farm', 'fix-the-flaky-test-9b81d0', 'README.md'), 'changed\n')

  await t.click('.app__settings')
  await until(`Boolean(document.querySelector('.settings__nav'))`, 'Settings')
  await run(`[...document.querySelectorAll('.settings__nav button')].find((b) => b.textContent.trim() === 'Remote & Access').click()`)
  await until(`document.querySelectorAll('.storage__row').length === 7`, 'Storage measured')
  await both('storage')
  // A worktree with uncommitted changes: removed only once that's confirmed.
  await run(`[...document.querySelectorAll('.storage__row')].find((r) => r.textContent.includes('uncommitted change')).querySelector('button').click()`)
  await until(`[...document.querySelectorAll('.storage__row button')].some((b) => b.textContent === 'Remove with its changes')`, 'the confirmation')
  await both('storage-confirm')
  await run(`[...document.querySelectorAll('.storage__row button')].find((b) => b.textContent === 'Cancel').click()`)
  // Old threads' files removed: the folder of no thread's.
  await run(`[...document.querySelectorAll('.storage__row')][3].querySelector('button').click()`)
  await run(`[...document.querySelectorAll('.storage__row')][3].querySelectorAll('button')[1].click()`)
  await until(`document.querySelector('.storage__done')?.textContent.startsWith('Freed')`, 'what it freed')
  await both('storage-freed')
})
