// `superego`, the command line, end to end (harness.ts): the daemon started on demand, threads, settings, providers,
// actions, projects, restarts, sign-in, its skill, and which profile extension commands act on. Profiles are
// cli-profiles.test.ts, other machines cli-machines.test.ts.
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { home, starting, superego, superegoJson, until, useHome } from './harness.ts'

describe('superego', () => {
  useHome({ authorTypes: true })

  it('counts nothing unread without starting a daemon', async () => {
    const empty = join(home, 'empty')
    expect(await superego(['unread', '--count'], undefined, undefined, { SUPEREGO_HOME: empty })).toBe('0\n')
    expect(JSON.parse(await superego(['unread', '--json'], undefined, undefined, { SUPEREGO_HOME: empty }))).toEqual({ count: 0, threads: [] })
    expect(existsSync(join(empty, 'daemon.pid'))).toBe(false)
  })

  it('starts the daemon on demand and runs threads', async () => {
    const created = await superegoJson(['start', home, '-p', 'hi from the cli'])
    expect(created).toMatchObject({ machine: 'local', cwd: home })
    await until(async () => (await superegoJson(['threads']))[0]?.status.state === 'done')
    await superego(['send', created.id, 'again'])
    expect((await superego(['ls'])).split('\n')[0]).toContain('hi from the cli')
    expect(await superegoJson(['daemon', 'status'])).toMatchObject({ running: true })
  }, starting(1))

  it('snoozes a thread out of the list until a time, lists the snoozed ones, and unsnoozes it', async () => {
    const created = await superegoJson(['start', home, '-p', 'snooze me'])
    expect(await superego(['snooze', created.id, '--until', '2h'])).toMatch(new RegExp(`^Snoozed thread ${created.id} until `))
    expect((await superegoJson(['threads'])).some((t: any) => t.id === created.id)).toBe(false)
    const [snoozed] = await superegoJson(['threads', '--snoozed'])
    expect(snoozed).toMatchObject({ id: created.id, snoozed: { until: expect.any(Number) } })
    expect(await superego(['threads', '--snoozed'])).toMatch(/Until /)
    await expect(superego(['snooze', created.id, '--until', 'whenever'])).rejects.toThrow(/--until whenever: a while/)
    expect(await superego(['unsnooze', created.id])).toBe(`Thread ${created.id} is back\n`)
    expect((await superegoJson(['threads'])).some((t: any) => t.id === created.id)).toBe(true)
  }, starting(1))

  it("reads a thread's last answer, waiting while it works, a message just sent too", async () => {
    const created = await superegoJson(['start', home, '-p', 'first question'])
    expect(await superegoJson(['read', created.id, '--wait'])).toMatchObject({ thread: { id: created.id, state: 'done' }, answer: 'echo: first question' })
    await superego(['send', created.id, 'second question'])
    // Right after the send: its answer to that, not the one before.
    expect(await superego(['read', created.id, '--wait'])).toMatch(/^Done · first question\n\necho: second question\n$/)
    await expect(superego(['read', 'nope'])).rejects.toThrow(/No thread nope/)
  }, starting(1))

  it("prints a command's own usage with --help, and exits 0", async () => {
    const usage = await superego(['extension', 'test', '--help'])
    expect(usage).toMatch(/^Usage:\n {2}superego extension test \[extension\]/)
    expect(usage).toContain('--timeout <seconds>')
    expect(usage).not.toContain('machines')
    expect(await superego(['help', 'profile'])).toContain('superego profile new [name] [--user]')
    await expect(superego(['profile', 'bogus'])).rejects.toThrow(/See: superego profile --help/)
  })

  it('reads and changes settings, and stores API keys', async () => {
    await superego(['settings', 'set', 'agent.model', 'faux/faux-1'])
    expect((await superegoJson(['settings'])).values['agent.model']).toBe('faux/faux-1')
    await superego(['settings', 'reset', 'agent.model'])
    expect((await superegoJson(['settings'])).values['agent.model']).toBe(null)
    await expect(superego(['settings', 'set', 'agent.model', 'nope/nope'])).rejects.toThrow(/unknown choice/)

    await superego(['providers', 'key', 'anthropic'], 'sk-ant-test\n')
    expect((await superegoJson(['providers'])).find((p: any) => p.id === 'anthropic')).toMatchObject({ stored: true, auth: { type: 'api_key' } })
    await superego(['providers', 'sign-out', 'anthropic'])
    expect((await superegoJson(['providers'])).find((p: any) => p.id === 'anthropic').stored).toBe(false)

    // Secrets: listed by whether each is set, never their values; one no extension declares isn't asked for.
    const secrets = await superegoJson<{ key: string; set: boolean }[]>(['secrets'])
    expect(secrets.every((s) => typeof s.key === 'string' && typeof s.set === 'boolean')).toBe(true)
    await expect(superego(['secrets', 'set', 'no.such'], 'x\n')).rejects.toThrow(/No secret no\.such on This computer/)
    expect(await superegoJson(['secrets', 'clear', 'no.such'])).toEqual({ key: 'no.such', set: false })
  })

  it('lists every provider, signed-in first; adds an OpenAI-compatible one; stars models', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/v1/models' && request.headers.authorization === 'Bearer sk-mock') return response.end(JSON.stringify({ data: [{ id: 'mock-a' }, { id: 'mock-b' }] }))
      response.writeHead(401).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`

    await superego(['providers', 'key', 'groq'], 'gsk-test\n')
    const providers = await superegoJson(['providers'])
    expect(providers[0]).toMatchObject({ id: 'groq', auth: { type: 'api_key' } })
    expect(providers.map((p: any) => p.id)).toEqual(expect.arrayContaining(['mistral', 'amazon-bedrock', 'github-copilot']))
    expect(await superego(['providers'])).toMatch(/groq\s+api key \(stored credential\)\s+\d+ models/)

    expect(await superego(['providers', 'add', '--name', 'Mock', '--base-url', baseUrl, '--key', '-'], 'sk-mock\n')).toContain('with 2 models: mock-a, mock-b')
    expect((await superegoJson(['models'])).filter((m: any) => m.group === 'Mock').map((m: any) => m.value)).toEqual(['mock/mock-a', 'mock/mock-b'])
    await superego(['models', 'favourite', 'mock/mock-b'])
    expect(await superego(['models'])).toMatch(/★ mock\/mock-b/)
    await expect(superego(['models', 'favourite', 'mock/nope'])).rejects.toThrow(/No model mock\/nope/)
    await superego(['models', 'unfavourite', 'mock/mock-b'])
    expect(await superego(['models'])).not.toMatch(/★ mock\/mock-b/)

    await superego(['providers', 'remove', 'mock'])
    await superego(['providers', 'sign-out', 'groq'])
    expect((await superegoJson(['providers'])).some((p: any) => p.id === 'mock')).toBe(false)
  })

  it('lists actions and runs any of them with do', async () => {
    const actions = await superegoJson(['actions'])
    expect(actions.map((a: any) => a.id)).toEqual(expect.arrayContaining(['thread.start', 'thread.rename', 'agent-ui.answer']))
    expect(await superego(['actions'])).toMatch(/thread\.rename\s+thread title\s+Rename the thread/)
    const created = await superegoJson(['do', 'thread.start', '--title', 'via do'])
    await superego(['do', 'thread.rename', '--thread', created.id, '--title', 'renamed via do'])
    expect((await superegoJson(['threads'])).find((s: any) => s.id === created.id).title).toBe('renamed via do')
    await superego(['do', 'thread.rename', `--params`, JSON.stringify({ thread: created.id, title: 'from json' })])
    expect((await superegoJson(['threads'])).find((s: any) => s.id === created.id).title).toBe('from json')
    await expect(superego(['do', 'thread.rename', '--thread', created.id])).rejects.toThrow(/title/)
    await expect(superego(['do', 'nope.nope'])).rejects.toThrow(/nope\.nope/)
    expect((await superegoJson(['actions', 'log'])).some((e: any) => e.id === 'thread.rename' && e.source === 'cli')).toBe(true)
  })

  it('makes, names, gives an icon to, moves and removes a project', async () => {
    mkdirSync(join(home, 'acme', 'src'), { recursive: true })
    mkdirSync(join(home, 'acme-2'), { recursive: true })
    const project = realpathSync(join(home, 'acme'))
    const other = realpathSync(join(home, 'acme-2'))
    await expect(superego(['project', 'rename', 'X'], undefined, project)).rejects.toThrow(/isn't in a project/)
    const made = await superegoJson(['project', 'add', '--name', 'Acme', '--icon', '🚀'], undefined, join(project, 'src'))
    onTestFinished(async () => { await superego(['project', 'rm', made.id]).catch(() => {}) })
    // A plain folder's project is that folder, not the one you're in.
    expect(made).toMatchObject({ name: 'Acme', icon: '🚀', paths: [join(project, 'src')] })
    expect(await superego(['project', 'rename', 'Acme Inc'], undefined, join(project, 'src'))).toBe('Renamed Acme to Acme Inc\n')
    expect(await superego(['project', 'icon', 'Acme Inc', 'rocket-launch'])).toBe("Acme Inc's icon: rocket-launch\n")
    expect(await superego(['project', 'path', 'add', made.id, other])).toBe(`Acme Inc's paths: ${join(project, 'src')}, ${other}\n`)
    expect(await superego(['project', 'path'], undefined, other)).toBe(`${join(project, 'src')}\n${other}\n`)
    expect(await superego(['project', 'list'])).toMatch(new RegExp(`rocket-launch\\s+Acme Inc\\s+${made.id}`))
    expect(await superego(['project', 'path', 'rm', other], undefined, other)).toBe(`Acme Inc's paths: ${join(project, 'src')}\n`)
    expect(await superego(['project', 'icon', '--reset'], undefined, join(project, 'src'))).toBe('Acme Inc has no icon now\n')
    expect(await superego(['project', 'rm', 'acme inc'])).toBe(`Removed Acme Inc (${made.id}). Its threads stay, outside any project\n`)
    expect(await superegoJson(['project'])).toEqual([])
  })

  it('restarts the daemon onto the installed code, keeping threads and its environment', async () => {
    // Started with a key in its environment (as by `box run superego daemon restart`); restarted from a client without one.
    await superego(['daemon', 'stop'])
    await superego(['daemon', 'restart'], undefined, undefined, { ANTHROPIC_API_KEY: 'sk-ant-env' })
    const before = await superegoJson(['daemon', 'status'])
    expect(before).toMatchObject({ running: true, current: true })
    const restarted = await superegoJson(['daemon', 'restart'])
    expect(restarted).toMatchObject({ restarted: true, from: before.build, build: before.build })
    const after = await superegoJson(['daemon', 'status'])
    expect(after.pid).not.toBe(before.pid)
    expect((await superegoJson(['threads'])).some((s: any) => s.title === 'hi from the cli')).toBe(true)
    expect((await superegoJson(['providers'])).find((p: any) => p.id === 'anthropic')).toMatchObject({ auth: { source: 'ANTHROPIC_API_KEY' } })

    // Restarted from a shell with another key (`box run superego daemon restart` on a daemon the app started): both.
    await superego(['daemon', 'restart'], undefined, undefined, { OPENAI_API_KEY: 'sk-env' })
    const auth = await superegoJson(['providers'])
    expect(auth.find((p: any) => p.id === 'anthropic')).toMatchObject({ auth: { source: 'ANTHROPIC_API_KEY' } })
    expect(auth.find((p: any) => p.id === 'openai')).toMatchObject({ auth: { source: 'OPENAI_API_KEY' } })
  }, starting(3))

  it('marks threads waiting for sign-in, and says how to sign in again', async () => {
    // The scripted model rejects a key that starts with "reject", as Anthropic does one it doesn't know.
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ faux: { type: 'api_key', key: 'reject-me' } }))
    const created = await superegoJson(['start', home, '-p', 'are you there'])
    await until(async () => (await superegoJson(['threads'])).find((t: any) => t.id === created.id)?.status.kind === 'auth')
    const listed = await superego(['threads'])
    expect(listed).toMatch(new RegExp(`${created.id}\\s+Sign in\\s`))
    expect(listed).toContain('faux rejected the API key')
    expect(listed).toContain('superego providers key faux')
    expect(await superego(['providers', 'retry', 'faux'])).toContain('Retrying 1 thread')
    // Signed in again: it goes on by itself.
    writeFileSync(join(home, 'auth.json'), JSON.stringify({}))
    await until(async () => (await superegoJson(['threads'])).find((t: any) => t.id === created.id)?.status.state === 'done')
    expect(await superego(['threads'])).not.toContain('rejected')
  })

  it('prints its skill: the overview, which lists every topic, and each topic', async () => {
    const overview = await superego(['--skill'])
    expect(overview).toMatch(/^---\nname: superego\ndescription: .+\n---\n/)
    const listed = [...overview.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]).sort()
    const pages = (await readdir(fileURLToPath(new URL('../skill/', import.meta.url)))).filter((f) => f.endsWith('.md') && f !== 'SKILL.md').map((f) => f.replace(/\.md$/, '')).sort()
    expect(listed).toEqual(pages)
    expect(await superego(['--skill', 'profiles'])).toMatch(/^# Profiles\n/)
    // The guide is one of them (skill.test.ts checks the pages link only to what ships beside them).
    expect(await superego(['--skill', 'guide'])).toMatch(/^# Writing extensions\n/)
    await expect(superego(['--skill', 'nope'])).rejects.toThrow(/Topics: asks, bundled, cheatsheet, cli/)
  })

  it('tells which profile extension commands act on: the one you are in, else the default, else how to pick', async () => {
    await superego(['extension', 'new', 'notes', '--user'])
    const profile = join(home, 'profiles', 'default')
    // In its folder (deep in it), no -P or --user needed.
    const reloaded = await superego(['extension', 'reload'], undefined, join(profile, 'notes'))
    expect(reloaded).toContain(`Daemon loaded default (${profile}). Check the open pane for UI errors.`)
    expect(reloaded).toMatch(new RegExp(`^Profile default \\(yours, ${profile}\\): the one you're in\\.`))
    const tested = await superego(['extension', 'test', 'notes.test.ts'], undefined, join(profile, 'notes'))
    expect(tested).toMatch(/^Profile default \(yours, .*\): the one you're in/)
    expect(tested).toContain('passed')
    // Elsewhere, the folder's default; a profile that isn't there lists those that are.
    const project = join(home, 'project')
    mkdirSync(join(project, '.superego', 'profiles', 'lab'), { recursive: true })
    writeFileSync(join(project, '.superego', 'profiles', 'lab', 'profile.ts'), `export default {}\n`)
    expect(await superego(['extension', 'reload'], undefined, project)).toMatch(/: the folder's default\. Another: -P <name> --user/)
    // One named, the project's (not in a project here, so the daemon has none to load).
    await expect(superego(['extension', 'reload', '-P', 'lab'], undefined, project)).rejects.toThrow(/No profile lab for .*project\/\.superego\/profiles\/lab\n/)
    const error = await superego(['extension', 'reload', '-P', 'nope'], undefined, project).then(() => '', (e: Error) => e.message)
    expect(error).toMatch(/No profile nope here or of yours\. The profiles here:\n {2}lab +project +.*lab\n {2}default +yours +/)
    expect(error).toContain('Pick one: superego extension reload -P <name> (yours: -P <name> --user)')
    // An installed extension's tests, run in its folder: no profile to pick.
    const installed = join(home, 'user-extensions', 'hello')
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'daemon.ts'), `import { defineDaemonExtension } from 'superego'\nexport default defineDaemonExtension({ name: 'hello', setup() {} })\n`)
    writeFileSync(join(installed, 'hello.test.ts'), `import { expect, it } from 'vitest'\nimport hello from './daemon.ts'\nit('is named', () => { expect(hello.name).toBe('hello') })\n`)
    const ran = await superego(['extension', 'test'], undefined, installed)
    expect(ran).toMatch(/^Extension hello \(installed, .*hello\)/)
    expect(ran).toContain('passed')
  }, starting(1) + 120_000)

  it('stops the daemon', async () => {
    expect(await superegoJson(['daemon', 'stop'])).toMatchObject({ stopped: true })
    expect(await superegoJson(['daemon', 'status'])).toMatchObject({ running: false })
  })

  it('names a daemon that holds the data folder without listening', async () => {
    // As one stuck starting or stopping says of itself (see the daemon's claim.ts): this test's process, here.
    writeFileSync(join(home, 'daemon.owner'), JSON.stringify({ pid: process.pid, build: 'b1' }))
    onTestFinished(() => rmSync(join(home, 'daemon.owner'), { force: true }))
    expect(await superegoJson(['daemon', 'status'])).toMatchObject({ running: false, holder: { pid: process.pid, build: 'b1' } })
    expect(await superego(['daemon', 'status'])).toContain(`Not running: daemon ${process.pid} (build b1) holds ${home} but isn't listening.`)
  })

  it('stops a daemon still on its way, once it listens, rather than leave it to start after', async () => {
    // A daemon named in the pid file that listens only after a while (as a busy machine starts one), answering hello.
    const dir = join(home, 'starting')
    mkdirSync(dir, { recursive: true })
    const daemon = execFile(process.execPath, ['-e', `
      const net = require('node:net')
      process.on('SIGTERM', () => process.exit(0))
      setTimeout(() => net.createServer((conn) => {
        let buffer = ''
        conn.setEncoding('utf8')
        conn.on('error', () => {})
        conn.on('data', (chunk) => {
          buffer += chunk
          for (let at; (at = buffer.indexOf('\\n')) >= 0;) {
            const request = JSON.parse(buffer.slice(0, at))
            buffer = buffer.slice(at + 1)
            if (request.id !== undefined) conn.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { machine: { pid: process.pid } } }) + '\\n')
          }
        })
      }).listen(${JSON.stringify(join(dir, 'superego.sock'))}), 3000)
    `])
    writeFileSync(join(dir, 'daemon.pid'), String(daemon.pid))
    const exited = new Promise((resolve) => daemon.once('exit', resolve))
    expect(JSON.parse(await superego(['daemon', 'stop', '--json'], undefined, undefined, { SUPEREGO_HOME: dir }))).toEqual({ stopped: true, pid: daemon.pid })
    await exited
  }, starting(0))
})
