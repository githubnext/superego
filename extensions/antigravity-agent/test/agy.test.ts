// The user's `agy`: where it's found, what `agy models` lists, and whether it's signed in (on a fake `agy`).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAgy, findAgy, parseModelsOutput } from '../src/agy.ts'
import { FALLBACK_MODELS } from '../src/shared.ts'
import { fakeAgy, type FakeAgy } from './fake.ts'

describe('parseModelsOutput', () => {
  it("groups each model's thinking levels under its base id, in the order listed, levels ordered low to max", () => {
    const out = [
      'Fetching available models...',
      'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
      'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
      'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
      'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
      'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
      'gemini-4-neon-max\tGemini 4 Neon (Max)\r',
      '',
    ].join('\n')
    expect(parseModelsOutput(out)).toEqual([
      { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', thinking: ['low', 'medium', 'high', 'xhigh'] },
      { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['xhigh', 'max'] },
    ])
  })

  it('takes a model without a level as one of its own, and ignores what isn\'t a model', () => {
    expect(parseModelsOutput('orchestrator\tOrchestrator\nsome-model-pro\tSome Model Pro\nnot a model line\n\tno id\n')).toEqual([
      { value: 'orchestrator', label: 'Orchestrator', thinking: [] },
      { value: 'some-model-pro', label: 'Some Model Pro', thinking: [] },
    ])
    expect(parseModelsOutput('')).toEqual([])
  })
})

describe('findAgy', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
  const home = () => { const dir = mkdtempSync(join(tmpdir(), 'agy-home-')); dirs.push(dir); return dir }
  const put = (file: string) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, '#!/bin/sh\n'); chmodSync(file, 0o755); return file }

  it("is the one given, else ~/.local/bin/agy, else on the login shell's PATH", async () => {
    const at = home()
    expect(await findAgy('/opt/agy', undefined, at)).toBe('/opt/agy')
    const bin = join(at, 'bin')
    const onPath = put(join(bin, 'agy'))
    expect(await findAgy(undefined, async () => ({ env: { PATH: bin } }), at)).toBe(onPath)
    const installed = put(join(at, '.local', 'bin', 'agy'))
    expect(await findAgy(undefined, async () => ({ env: { PATH: bin } }), at)).toBe(installed)
  })

  it("says why the login shell couldn't be read when it's nowhere", async () => {
    const saved = process.env.PATH
    process.env.PATH = home()
    try {
      await expect(findAgy(undefined, async () => ({ error: 'the shell hung' }), home())).rejects.toThrow('the shell hung')
      expect(await findAgy(undefined, async () => ({ env: { PATH: '' } }), home())).toBeUndefined()
    } finally { process.env.PATH = saved }
  })
})

describe('checkAgy', () => {
  let fake: FakeAgy
  afterEach(() => fake?.remove())

  it('says its version, that it is signed in, and the models of its plan', async () => {
    fake = fakeAgy()
    const check = await checkAgy(fake.path)
    expect(check).toEqual({
      version: '1.5.25', loggedIn: true,
      models: [
        { value: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['low', 'high'] },
        { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', thinking: ['low', 'medium', 'high', 'xhigh'] },
        { value: 'orchestrator', label: 'Orchestrator', thinking: [] },
      ],
    })
  })

  it('says when it is signed out, offering the models it last had', async () => {
    fake = fakeAgy({ signedIn: false })
    expect(await checkAgy(fake.path)).toEqual({ version: '1.5.25', loggedIn: false, models: FALLBACK_MODELS })
  })

  it("says why it couldn't tell, when agy fails otherwise", async () => {
    fake = fakeAgy()
    writeFileSync(fake.path, '#!/bin/bash\n[ "$1" = "--version" ] && echo 1.5.25 && exit 0\necho "network unreachable" >&2\nexit 1\n')
    expect(await checkAgy(fake.path)).toEqual({ version: '1.5.25', loggedIn: false, models: FALLBACK_MODELS, error: 'network unreachable' })
    writeFileSync(fake.path, '#!/bin/bash\n[ "$1" = "--version" ] && echo 1.5.25 && exit 0\nsleep 5\n')
    expect(await checkAgy(fake.path, {}, 300)).toMatchObject({ loggedIn: false, error: 'agy models took over 0.3s' })
  })

  it('aborts and escalates to SIGKILL when a check subprocess ignores SIGTERM', async () => {
    fake = fakeAgy()
    writeFileSync(fake.path, '#!/bin/sh\ntrap "" TERM\nsleep 30\n')
    const ac = new AbortController()
    const started = Date.now()
    setTimeout(() => ac.abort(), 50)
    const result = await checkAgy(fake.path, {}, 10_000, ac.signal, 150)
    expect(result.loggedIn).toBe(false)
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  it('times out and escalates to SIGKILL when a check subprocess ignores SIGTERM', async () => {
    fake = fakeAgy()
    writeFileSync(fake.path, '#!/bin/sh\ntrap "" TERM\nsleep 30\n')
    const started = Date.now()
    const result = await checkAgy(fake.path, {}, 100, undefined, 150)
    expect(result).toMatchObject({ loggedIn: false, error: 'agy models took over 0.1s' })
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  /** An `agy` whose `models` first leaves a process in a session of its own, holding its output open, then runs `then`. */
  const leaving = (then: string) => {
    fake = fakeAgy()
    const pidFile = join(fake.dir, 'left')
    writeFileSync(fake.path, `#!/bin/bash
[ "$1" = "--version" ] && echo 1.5.25 && exit 0
"${process.execPath}" -e '
  const left = require("node:child_process").spawn("sleep", ["30"], { detached: true, stdio: ["ignore", "inherit", "inherit"] })
  require("node:fs").writeFileSync(process.argv[1], String(left.pid))
  left.unref()
' "${pidFile}"
${then}
`)
    return { left: () => Number(readFileSync(pidFile, 'utf8')) }
  }
  const pipes = () => process.getActiveResourcesInfo().filter((r) => r === 'PipeWrap').length

  it.skipIf(process.platform === 'win32')('settles when a process out of its reach holds its output past SIGKILL, and lets go of the pipes', async () => {
    for (const how of ['timeout', 'abort'] as const) {
      const { left } = leaving('trap "" TERM\nwhile :; do sleep 1; done')
      const before = pipes()
      const ac = new AbortController()
      const started = Date.now()
      const checking = checkAgy(fake.path, {}, how === 'timeout' ? 3_000 : 20_000, ac.signal, 150)
      if (how === 'abort') void expect.poll(() => existsSync(join(fake.dir, 'left')), { timeout: 10_000 }).toBe(true).then(() => ac.abort())
      try {
        expect(await checking).toMatchObject({ version: '1.5.25', loggedIn: false, error: expect.any(String) })
        expect(Date.now() - started).toBeLessThan(10_000)
        // Still there, holding its end: only ours is closed.
        expect(() => process.kill(left(), 0)).not.toThrow()
        await expect.poll(pipes).toBe(before)
      } finally { process.kill(left(), 'SIGKILL'); fake.remove() }
    }
  }, 30_000)

  it.skipIf(process.platform === 'win32')('takes what agy said once it exits, whoever still holds its output', async () => {
    const { left } = leaving("printf 'orchestrator\\tOrchestrator\\n'")
    const started = Date.now()
    try {
      expect(await checkAgy(fake.path, {}, 20_000, undefined, 150)).toEqual({ version: '1.5.25', loggedIn: true, models: [{ value: 'orchestrator', label: 'Orchestrator', thinking: [] }] })
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally { process.kill(left(), 'SIGKILL') }
  })
})
