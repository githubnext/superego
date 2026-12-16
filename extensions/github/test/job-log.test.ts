import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { log } from '../src/activity-gh.ts'
import { ghRunner, splitResponse } from '../src/gh.ts'

const args = ['api', '-i', '--hostname', 'github.com', 'repos/a/b/actions/jobs/7/logs']
async function runner(script: string, timeout?: number) {
  const dir = await mkdtemp(join(tmpdir(), 'job-log-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'gh'), `#!${process.execPath}\n${script}`, { mode: 0o755 })
  return ghRunner(async () => ({ PATH: dir }), timeout)
}

const large = `
  const block = Buffer.alloc(1024 * 1024, 120)
  for (let i = 0; i < 33; i++) process.stdout.write(block)
`

it('keeps headers and a bounded tail past 32 MiB, including on the ANSI retry', async () => {
  const gh = await runner(`
    if (process.argv.at(-1).endsWith('/jobs/7')) {
      console.log(JSON.stringify({ id: 7, run_id: 42, run_attempt: 1 }))
    } else if (!process.argv.includes('--allow-escape-sequences')) {
      console.error('pass --allow-escape-sequences')
      process.exitCode = 1
    } else {
      process.stdout.write('HTTP/2 200 OK\\r\\nX-RateLimit-Remaining: 73\\r\\n\\r\\nstart')
      ${large}
      console.log('\\x1b[31mfinal ✓\\x1b[0m')
    }
  `)
  const { text } = await log(async (command, options) => {
    const run = await gh(command, options)
    if (command.includes('--allow-escape-sequences')) {
      expect(run.code).toBe(0)
      const { status, headers, body } = splitResponse(run.stdout)
      expect(status).toBe(200)
      expect(headers['x-ratelimit-remaining']).toBe('73')
      expect(body.length).toBeLessThan(300_000)
      expect(body).not.toContain('start')
    }
    return run
  }, 'https://github.com/a/b/actions/runs/42', 7, 1, new AbortController().signal)
  expect(text.startsWith('… earlier lines omitted …\n')).toBe(true)
  expect(text.endsWith('final ✓\n')).toBe(true)
})

it('preserves HTTP errors and stderr', async () => {
  const gh = await runner(`console.log('HTTP/2 429\\nRetry-After: 60\\n\\nslow down'); console.error('gh: HTTP 429'); process.exitCode = 1`)
  const run = await gh(args)
  expect(run.code).toBe(1)
  expect(run.stderr).toBe('gh: HTTP 429\n')
  expect(splitResponse(run.stdout)).toEqual({ status: 429, headers: { 'retry-after': '60' }, body: 'slow down\n' })
})

it('rejects a local buffer overflow on non-log reads instead of returning a host failure', async () => {
  const gh = await runner(large)
  await expect(gh(['api', 'graphql'])).rejects.toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
})

it('rejects cancellation and deadline expiry rather than returning a partial log or a null exit', async () => {
  const gh = await runner(`console.log('partial'); setInterval(() => {}, 1000)`, 500)
  const controller = new AbortController()
  const run = gh(args, { signal: controller.signal })
  setTimeout(() => controller.abort(), 100)
  await expect(run).rejects.toMatchObject({ name: 'AbortError' })
  await expect(gh(args)).rejects.toMatchObject({ name: 'TimeoutError' })
})

it("runs gh with no forced terminal or colour from the shell's environment", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gh-env-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'gh'), `#!${process.execPath}\nconst { GH_FORCE_TTY, CLICOLOR_FORCE, FORCE_COLOR, NO_COLOR, CLICOLOR } = process.env\nconsole.log(JSON.stringify({ GH_FORCE_TTY, CLICOLOR_FORCE, FORCE_COLOR, NO_COLOR, CLICOLOR }))`, { mode: 0o755 })
  const gh = ghRunner(async () => ({ PATH: dir, GH_FORCE_TTY: '1', CLICOLOR_FORCE: '1', FORCE_COLOR: '1' }))
  const run = await gh(['pr', 'view', '1', '--json', 'title'])
  expect(JSON.parse(run.stdout)).toEqual({ NO_COLOR: '1', CLICOLOR: '0' })
})
