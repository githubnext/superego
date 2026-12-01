// Starting a process in the user's shell, as the runner does: what it writes is all the log has, and its exit status
// is written down.
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exitFile, startDetached } from '../src/spawn.ts'

const shells = ['/bin/sh', '/bin/bash', '/bin/dash', '/bin/zsh', '/usr/bin/zsh'].filter((shell) => existsSync(shell))

describe.skipIf(process.platform === 'win32')('a process started in a shell', () => {
  it.each(shells)('in %s, logs its output and errors alone, not what the shell says of having no terminal nor its logout', async (shell) => {
    const dir = await mkdtemp(join(tmpdir(), 'processes-spawn-'))
    try {
      const log = join(dir, 'log')
      const group = await startDetached({
        dir, log, cwd: dir, env: { HOME: dir }, grace: 1000, shell,
        // Its own `exit`: a login bash's "logout" as it goes isn't the command's.
        command: "echo out; echo err >&2; sh -c 'echo child >&2; exit 3' || exit 3",
      })
      expect((await group.exited).code).toBe(3)
      // After what the system's startup files print (Ubuntu's bash.bashrc, its sudo hint): the machine's, not the shell's.
      const text = await readFile(log, 'utf8')
      expect(text.endsWith('out\nerr\nchild\n')).toBe(true)
      expect(text).not.toMatch(/job control|tty|logout/)
      expect(await readFile(exitFile(dir), 'utf8')).toBe('3\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('says so when there is no such shell', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'processes-spawn-'))
    try {
      const log = join(dir, 'log')
      const group = await startDetached({ dir, log, cwd: dir, env: {}, grace: 1000, shell: join(dir, 'missing', 'bash'), command: 'echo hi' })
      expect((await group.exited).code).toBe(127)
      expect(await readFile(log, 'utf8')).toContain(join(dir, 'missing', 'bash'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
