// askLoginShell: the user's login shell asked something, whatever its startup files do. Detached from the terminal
// (it can't take it from whoever started it, nor wait on it), and gone, all of it, by its timeout and a grace.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { askLoginShell } from '../src/login-shell.ts'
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
