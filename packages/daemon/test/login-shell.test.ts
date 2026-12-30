// loginShell: a command run in the user's login, interactive shell, stopped as one with what it started, its output its
// own. askLoginShell: the user's login shell asked something, whatever its startup files do. Detached from the terminal
// (it can't take it from whoever started it, nor wait on it), and gone, all of it, by its timeout and a grace.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { askLoginShell, loginShell } from '../src/login-shell.ts'
import { spawnGroup } from '../src/process-group.ts'
import { readLoginEnv } from '../src/login-env.ts'

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

let home: string
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'superego-login-shell-')) })
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

/** A login bash whose startup file is `profile`, in `home`. */
const bash = async (profile: string) => {
  await writeFile(join(home, '.bash_profile'), profile)
  return { ...process.env, HOME: home }
}

const shells = ['/bin/sh', '/bin/bash', '/bin/dash', '/bin/zsh', '/bin/ksh', '/bin/mksh'].filter((shell) => existsSync(shell))

describe.skipIf(process.platform === 'win32')('loginShell', () => {
  /** `command` started in `shell`, whose startup files (whichever it reads) are `profile`; its output as it's done. */
  const start = async (shell: string, command: string, profile = '') => {
    for (const file of ['.profile', '.bash_profile', '.zshrc']) await writeFile(join(home, file), profile)
    const tmp = join(home, 'tmp')
    await mkdir(tmp)
    const { file, args } = loginShell(command, { shell })
    const run = spawnGroup(file, args, { cwd: home, env: { ...process.env, HOME: home, ZDOTDIR: home, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'], grace: 10_000 })
    const out = { stdout: '', stderr: '' }
    run.child.stdout!.on('data', (chunk) => { out.stdout += chunk })
    run.child.stderr!.on('data', (chunk) => { out.stderr += chunk })
    const closed = new Promise((resolve) => run.child.once('close', resolve))
    return { run, out, tmp, done: async () => { const exit = await run.exited; await closed; return exit } }
  }

  it.each(shells)("in %s, has the user's PATH and aliases, and keeps stdout and stderr apart, less what the shell says itself", async (shell) => {
    const { out, tmp, done } = await start(shell, "hi there; echo \"$FROM_PROFILE\"; echo err >&2; sh -c 'echo child >&2'; exit 3", "export FROM_PROFILE=yes\nalias hi='echo hello'\necho 'startup broke' >&2\n")
    expect(await done()).toEqual({ code: 3, signal: null, stopped: false })
    // After what the system's own startup files print.
    expect(out.stdout).toMatch(/(^|\n)hello there\nyes\n$/)
    expect(out.stderr).toMatch(/startup broke\nerr\nchild\n$/)
    expect(out.stderr).not.toMatch(/job control|tty|logout/)
    expect(await readdir(tmp)).toEqual([])
  })

  it.each(shells)('in %s, stops on SIGTERM well within the grace, with what it started in the background', async (shell) => {
    const { run, done } = await start(shell, 'sleep 30 & echo $! > sleeper.pid; while :; do sleep 0.05; done')
    let sleeper = 0
    await expect.poll(async () => sleeper = Number(await readFile(join(home, 'sleeper.pid'), 'utf8').catch(() => '')), { timeout: 10_000 }).toBeGreaterThan(0)
    const started = Date.now()
    void run.stop()
    expect(await done()).toEqual({ code: 143, signal: null, stopped: true })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(isRunning(sleeper)).toBe(false)
  })

  it('says what the startup files said when they end the shell before the command', async () => {
    const { out, done } = await start('/bin/sh', 'echo never', 'echo "giving up" >&2\nexit 7\n')
    expect((await done()).code).toBe(7)
    expect(out.stderr).toMatch(/giving up\n$/)
    expect(out.stdout).not.toContain('never')
  })

  it('says so when there is no such shell', async () => {
    const { out, done } = await start('/nonexistent/bash', 'echo never')
    expect((await done()).code).toBe(127)
    expect(out.stderr).toContain('/nonexistent/bash')
  })

  it("still runs, with the shell's stderr as it comes, when there's no file to keep it in", async () => {
    const { file, args } = loginShell('echo out; echo err >&2', { shell: '/bin/sh' })
    const run = spawnGroup(file, args, { env: { ...process.env, HOME: home, TMPDIR: '/nonexistent' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    for (const stream of [run.child.stdout!, run.child.stderr!]) stream.on('data', (chunk) => { text += chunk })
    const closed = new Promise((resolve) => run.child.once('close', resolve))
    expect((await run.exited).code).toBe(0)
    await closed
    expect(text).toContain('out\n')
    expect(text).toContain('err\n')
  })

  it("is the user's shell unless given one; fish and shells it doesn't know run by themselves", () => {
    const saved = process.env.SHELL
    process.env.SHELL = '/opt/bin/zsh'
    try { expect(loginShell('true').args).toContain('/opt/bin/zsh') } finally { if (saved === undefined) delete process.env.SHELL; else process.env.SHELL = saved }
    expect(loginShell('make', { shell: '/usr/bin/fish' })).toEqual({ file: '/usr/bin/fish', args: ['-l', '-i', '-c', 'status job-control none; make'] })
    expect(loginShell('make', { shell: '/usr/bin/nu' })).toEqual({ file: '/usr/bin/nu', args: ['-l', '-i', '-c', 'make'] })
  })
})

describe.skipIf(process.platform === 'win32')('askLoginShell', () => {
  it('answers', async () => {
    const env = await bash('export FROM_PROFILE=yes\n')
    expect(await askLoginShell('bash', 'printf "<%s>" "$FROM_PROFILE"', { env })).toEqual({ stdout: expect.stringContaining('<yes>') })
  })

  it('stops a shell that ignores SIGTERM, and what it started, within its timeout and grace', async () => {
    const env = await bash(`trap '' TERM\nsleep 30 & echo $! > "$HOME/sleeper.pid"\necho $$ > "$HOME/shell.pid"\nsleep 30\n`)
    const started = Date.now()
    const answer = await askLoginShell('bash', 'echo never', { env, timeout: 800, grace: 200 })
    expect(Date.now() - started).toBeLessThan(2500)
    expect(answer.error).toBe("it didn't answer within 0.8s")
    expect(answer.stdout).not.toContain('never')
    for (const file of ['shell.pid', 'sleeper.pid']) expect(isRunning(Number(await readFile(join(home, file), 'utf8')))).toBe(false)
  })

  it("doesn't wait on a startup file that reads the terminal or stdin", async () => {
    const env = await bash('read -r a < /dev/tty\nread -r b\n')
    const started = Date.now()
    expect((await askLoginShell('bash', 'printf "<ok>"', { env, timeout: 5000 })).stdout).toContain('<ok>')
    expect(Date.now() - started).toBeLessThan(4000)
  })

  it('says why a shell that fails failed', async () => {
    expect((await askLoginShell('/nonexistent/shell', 'true')).error).toMatch(/ENOENT/)
    const env = await bash('echo "broken profile" >&2\nexit 3\n')
    expect((await askLoginShell('bash', 'true', { env })).error).toBe('it exited with code 3: broken profile')
  })

  it("is how the login environment is read, a timeout said as such", async () => {
    await bash('trap "" TERM\nsleep 30\n')
    const saved = process.env.HOME
    process.env.HOME = home
    try {
      expect(await readLoginEnv({ shell: 'bash', timeout: 500 })).toEqual({ error: "Couldn't read your login shell's environment (bash): it didn't answer within 0.5s" })
    } finally { process.env.HOME = saved }
  })
})

// Started from a terminal (its own pty, whatever stdin is here: BSD `script` refuses a non-tty stdin), the app keeps
// it: an interactive shell given it would make itself the foreground for job control, and the app, now in the
// background, would be stopped (or refused, EIO) at its next touch.
const runInPty = (argv: string[], env: NodeJS.ProcessEnv) => new Promise<string>((resolve, reject) => {
  const runner = `
import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
out = bytearray()
while True:
    if not select.select([fd], [], [], 10)[0]:
        break
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    out.extend(chunk)
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(status))
`
  execFile('python3', ['-c', runner, ...argv], { env, timeout: 10_000, killSignal: 'SIGKILL' }, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stdout}${stderr}`)) : resolve(stdout))
})
describe.skipIf(process.platform === 'win32')('started from a terminal', () => {
  it("keeps the terminal while the probe runs, and isn't held past its timeout", async () => {
    await bash(`trap '' TERM\nsleep 30\n`)
    const probe = join(home, 'probe.ts')
    await writeFile(probe, `
import { askLoginShell } from ${JSON.stringify(fileURLToPath(new URL('../src/login-shell.ts', import.meta.url)))}
const asked = askLoginShell('bash', 'true', { timeout: 1000, grace: 200 })
await new Promise((resolve) => setTimeout(resolve, 400))
process.stdin.setRawMode(true)
process.stdin.setRawMode(false)
console.log('terminal kept')
console.log('answer:', (await asked).error)
process.exit(0)
`)
    const started = Date.now()
    const out = await runInPty([process.execPath, probe], { ...process.env, HOME: home, NODE_OPTIONS: '', NODE_NO_WARNINGS: '1' })
    expect(out).toContain('terminal kept')
    expect(out).toContain("answer: it didn't answer within 1s")
    expect(Date.now() - started).toBeLessThan(5000)
  })
})
