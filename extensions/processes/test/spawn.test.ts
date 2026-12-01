// Starting a process in the user's shell, as the runner does: what it writes is all the log has, and its exit status
// is written down.
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

  it.each(shells)('in %s, logs what its startup files say on stderr (a broken line in .profile), before the command’s output', async (shell) => {
    const dir = await mkdtemp(join(tmpdir(), 'processes-spawn-'))
    try {
      const log = join(dir, 'log')
      // A blank line too, which isn't worth logging.
      for (const file of ['.profile', '.bash_profile', '.zprofile', '.zshrc']) await writeFile(join(dir, file), 'echo "startup broke: $0" >&2; echo >&2\n')
      const group = await startDetached({ dir, log, cwd: dir, env: { HOME: dir, ZDOTDIR: dir }, grace: 1000, shell, command: 'echo out; false; exit' })
      expect((await group.exited).code).toBe(1)
      const text = await readFile(log, 'utf8')
      // From its own first line on: what the system's startup files print to stdout (Ubuntu's bash.bashrc, its sudo
      // hint) comes before, as it goes; the startup files' stderr is said as the command begins.
      expect(text.slice(text.indexOf('startup broke: '))).toMatch(/^(startup broke: .*\n)+out\n$/)
      expect(text).not.toMatch(/job control|tty|logout/)
      expect(existsSync(join(dir, 'startup'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('logs what the startup files said when the shell ends before the command (an `exit` in .profile)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'processes-spawn-'))
    try {
      const log = join(dir, 'log')
      await writeFile(join(dir, '.profile'), 'echo "giving up" >&2; echo >&2; exit 7\n')
      const group = await startDetached({ dir, log, cwd: dir, env: { HOME: dir }, grace: 1000, shell: '/bin/sh', command: 'echo out' })
      expect((await group.exited).code).toBe(7)
      const text = await readFile(log, 'utf8')
      expect(text.slice(text.indexOf('giving up'))).toBe('giving up\n')
      expect(text).not.toMatch(/job control|tty|out/)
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
