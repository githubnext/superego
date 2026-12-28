// processes against a real daemon: the agent's tools, a report back when a build ends, archiving stopping a thread's
// processes, and processes outliving a daemon restart (still running, ended while it was away, or lost).
import { execFileSync } from 'node:child_process'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { connectSocket, defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { PROTOCOL_VERSION, type Json } from '@superegotools/protocol'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { callTool, isRunning, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import { processesExtension, WAKES } from '../src/daemon.ts'
import { LIST, TROUBLE, type ProcessInfo } from '../src/shared.ts'

// A plain shell: the user's own startup files have no place in a test.
const processes = processesExtension({ shell: '/bin/sh', batching: { quietMs: 50, maxMs: 300 } })
const list = (daemon: TestDaemon, thread: string) => daemon.call<ProcessInfo[]>('processes.list', { thread })
const one = async (daemon: TestDaemon, thread: string) => (await list(daemon, thread))[0]!
/** What a thread's resolver of `@process:` says of a mention (the Mentions extension asks it so as a message is sent). */
const asker = defineDaemonExtension({
  name: 'asker',
  setup(superego) {
    superego.method('asker.process', async ({ thread, id }) => {
      const resolve = superego.mentionResolver('process', await superego.threads.get(String(thread)))
      return resolve ? `${resolve.noun}: ${(await resolve({ ref: `@process:${String(id)}`, id: String(id) })) ?? 'nothing'}` : 'no resolver'
    })
  },
})

describe.skipIf(process.platform === 'win32')('processes', () => {
  it('starts a build for the agent, and wakes the thread with how it ended after its turn', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: [
      callTool('process_start', { command: 'sleep 1; echo building; echo "src/a.ts(1,2): error"; exit 3', name: 'build' }),
      say('Started it.'),
      say('It failed: a.ts.'),
    ] })
    const thread = await daemon.thread('Build it')
    const [started] = await daemon.toolCalls(thread)
    expect(started!.result).toMatchObject({ isError: false, text: expect.stringMatching(/^p_[0-9a-f]{8} build \(task\): (running|failed)/) })
    // The report comes as a message from processes, and the agent answers it.
    await daemon.until(async () => (await daemon.info(thread)).status.msg === 'It failed: a.ts.', 'the report answered', 10_000)
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain('From process [build](process:p_')
    expect(transcript).toContain('exited with 3 after')
    expect(transcript).toContain('src/a.ts(1,2): error')
    // A task: what it came to is its result, no Restart under it.
    expect(transcript).not.toContain('processes.restart')
    const build = await one(daemon, thread.id)
    expect(build).toMatchObject({ name: 'build', kind: 'task', state: 'failed', exitCode: 3, owner: { thread: thread.id } })
    expect((await daemon.facts(thread)).processes).toEqual({ running: 0, starting: 0, failed: 1 })
    // Told to wait on a job's events, not to sleep on it.
    const { value } = await daemon.call<{ value: unknown }>('thread.watch', { thread: thread.id })
    expect(JSON.stringify(value)).toContain('Wait on events, never `sleep N` then a check')
    // Seen in the pane: no longer marked on the row.
    await daemon.dispatch('processes.seen', { id: build.id })
    await daemon.until(async () => (await daemon.facts(thread)).processes === undefined, 'the mark gone')
    await daemon.close()
  })

  it('posts no report of a job the agent started that ended while it was still at work in that turn', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: [
      callTool('process_start', { command: 'echo quick; exit 2', name: 'quick' }),
      // Still at work as it ends: waiting on another.
      callTool('process_start', { command: 'sleep 1', name: 'slow', wait: 10 }),
      say('Done.'),
      say('Noted.'),
    ] })
    const thread = await daemon.thread('Check it')
    expect((await one(daemon, thread.id)).state).toBe('failed')
    // A job ending after the turn is still reported: once it's in, the quick one's would have been too.
    await daemon.dispatch('processes.start', { thread: thread.id, command: 'exit 5', name: 'later' })
    await daemon.until(async () => (await daemon.info(thread)).status.msg === 'Noted.', 'the later one reported', 10_000)
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain('From process [later]')
    expect(transcript).not.toContain('From process [quick]')
    await daemon.close()
  })

  it('waits for a server to be ready, keeps it running after the turn, and stops it as its thread is archived', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: [
      // Where it serves, coloured as Vite does and in two pieces: kept with it while it runs.
      callTool('process_start', { command: 'echo booting; sleep 0.2; printf "  Local:   http://local"; sleep 0.2; printf "host:\\033[1m5173\\033[22m/\\n"; echo "ready in 5ms"; sleep 30', name: 'dev', ready: 'ready in', wait: 10 }),
      callTool('process_logs', { id: 'dev', lines: 5 }),
      say('Up.'),
    ] })
    const thread = await daemon.thread('Serve it')
    const [started, logs] = await daemon.toolCalls(thread)
    expect(started!.result!.text).toMatch(/dev \(server\): running, pid \d+/)
    expect(started!.result!.text).toMatch(/ready:\nbooting\n.*Local:.*\nready in 5ms/)
    expect(logs!.result!.text).toContain('ready in 5ms')
    // Their rows' one line: the process, and how it stands.
    expect(await daemon.transcript(thread)).toContain('"title":"dev","state":"ready on :5173","failed":false')
    const watched = await daemon.watch<ProcessInfo[]>(LIST, { scope: thread.id })
    const dev = await watched.until((l) => l[0]?.state === 'running' && Boolean(l[0].url))
    expect(dev[0]!.url).toBe('http://localhost:5173/')
    expect(isRunning(dev[0]!.pid!)).toBe(true)
    expect((await daemon.facts(thread)).processes).toEqual({ running: 1, starting: 0, failed: 0 })
    const { notes } = await daemon.dispatch<{ notes: Record<string, string> }>('thread.archive', { thread: thread.id })
    expect(notes.processes).toBe('stopped its process')
    expect(isRunning(dev[0]!.pid!)).toBe(false)
    const [stopped] = await daemon.call<ProcessInfo[]>('processes.list', { all: true })
    expect(stopped).toMatchObject({ state: 'exited', stopped: true })
    expect(stopped!.url).toBeUndefined()
    await daemon.close()
  })

  it('tells a server from a task: as said, else by `ready`, `keep` or a page it serves; a server’s report offers its Restart', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: [say('Noted.')] })
    const thread = await daemon.thread()
    const start = (spec: Record<string, unknown>) => daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, ...spec })
    const ready = await start({ name: 'ready', command: 'echo up; sleep 30', ready: 'up' })
    const kept = await start({ name: 'kept', command: 'sleep 30', keep: true, owner: { folder: thread.cwd } })
    const script = await start({ name: 'script', command: 'sleep 30' })
    const said = await start({ name: 'said', command: 'sleep 30', ready: 'never', kind: 'task' })
    expect([ready.kind, kept.kind, script.kind, said.kind]).toEqual(['server', 'server', 'task', 'task'])
    // A server's death wakes the thread (a task's any end does); a stop wakes nobody.
    expect([ready.notify, script.notify]).toEqual([undefined, undefined])
    // Printing where it serves makes one a server, unless it was said to be a task.
    // It prints only once let through the pipe: a start may otherwise resolve with what it printed taken in already.
    const gate = join(thread.cwd, 'gate')
    execFileSync('mkfifo', [gate])
    const serves = await start({ name: 'serves', command: `read _ < '${gate}'; echo "Local: http://localhost:5173/"; sleep 30` })
    const told = await start({ name: 'told', command: 'echo "Local: http://localhost:5174/"; sleep 30', kind: 'task' })
    expect(serves.kind).toBe('task')
    await writeFile(gate, '\n')
    const byName = async () => Object.fromEntries((await list(daemon, thread.id)).map((p) => [p.name, p]))
    await daemon.until(async () => Boolean((await byName()).serves?.url && (await byName()).told?.url), 'their pages')
    expect((await byName()).serves!.kind).toBe('server')
    expect((await byName()).told!.kind).toBe('task')
    // Defined again without a kind: inferred again.
    await daemon.dispatch('processes.stop', { id: said.id })
    expect(await daemon.dispatch<ProcessInfo>('processes.define', { thread: thread.id, name: 'said', command: 'sleep 30', ready: 'never' })).toMatchObject({ kind: 'server' })
    // A server that dies: its report offers its Restart.
    for (const p of [kept, script, serves, told]) await daemon.dispatch('processes.stop', { id: p.id })
    const crash = await start({ name: 'crash', command: 'echo up; sleep 0.3; exit 1', ready: 'up' })
    await daemon.until(async () => (await daemon.transcript(thread)).includes('From process [crash]'), 'the report', 10_000)
    expect(await daemon.transcript(thread)).toContain(`"action":"processes.restart","params":{"id":"${crash.id}"}`)
    await daemon.dispatch('processes.stop', { id: ready.id })
    await daemon.close()
  })

  it('keeps every server a run prints, opening the first unless one was asked for or picked, across restarts of it and of the daemon', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: [
      callTool('process_start', { command: 'echo "Local: http://localhost:5173/"; echo "Serving at http://127.0.0.1:8001"; echo up; sleep 30', name: 'asked', url: 'http://localhost:8000', ready: 'up', wait: 10 }),
      callTool('process_start', { command: 'true', name: 'elsewhere', url: 'https://example.com' }),
      say('Up.'),
    ] })
    const thread = await daemon.thread('Serve it')
    // Asked for: opened, printed or not; one elsewhere refused.
    const [asked, elsewhere] = await daemon.toolCalls(thread)
    expect(asked!.result!.text).toContain('at http://localhost:8000/ (also http://localhost:5173/, http://127.0.0.1:8001/)')
    expect(elsewhere!.result).toMatchObject({ isError: true, text: expect.stringContaining('not https://example.com') })

    // Vite first, then Laravel, its address in pieces cut inside its colours.
    const flag = join(thread.cwd, 'go')
    const command = `echo "Local: http://localhost:5173/"; until test -e ${flag}; do sleep 0.05; done; printf "running on [http://127.0.0.1:\\033["; sleep 0.3; printf "1m8000\\033[22m]\\n"; sleep 30`
    const { id } = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command, name: 'dev' })
    const dev = async () => (await list(daemon, thread.id)).find((p) => p.id === id)!
    const [vite, laravel] = ['http://localhost:5173/', 'http://127.0.0.1:8000/']
    await daemon.until(async () => (await dev()).url === vite, 'the first')
    await expect(daemon.dispatch('processes.pickUrl', { id, url: laravel })).rejects.toMatchObject({ kind: 'invalid' })
    // The second printed while no daemon runs: found as the next takes it back.
    await daemon.restart({ async whileStopped() { await writeFile(flag, ''); await new Promise((resolve) => setTimeout(resolve, 1000)) } })
    await daemon.until(async () => (await dev()).urls?.length === 2, 'both')
    expect(await dev()).toMatchObject({ urls: [vite, laravel], url: vite, kind: 'server' })
    expect(await daemon.dispatch('processes.pickUrl', { id, url: laravel })).toMatchObject({ url: laravel })
    // Run again: the one picked, once it's printed again; no address left of the last run meanwhile.
    await rm(flag)
    await daemon.dispatch('processes.restart', { id })
    await daemon.until(async () => (await dev()).url === vite, 'the first again')
    expect((await dev()).urls).toEqual([vite])
    await writeFile(flag, '')
    await daemon.until(async () => (await dev()).url === laravel, 'the one picked again')
    // Another asked for since: that one.
    const again = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command, name: 'dev', url: 'http://localhost:9000', ifRunning: 'restart' })
    expect(again).toMatchObject({ id, url: 'http://localhost:9000/' })
    await daemon.until(async () => (await dev()).urls?.length === 3, 'all three')
    expect((await dev()).url).toBe('http://localhost:9000/')
    const stopped = await daemon.dispatch<ProcessInfo>('processes.stop', { id })
    expect([stopped.url, stopped.urls]).toEqual([undefined, undefined])
    await daemon.close()
  })

  it('reads its output from a position, past a rotation, with its runs set apart, or a run’s own', async () => {
    const daemon = await testDaemon({ extensions: [processes] })
    const thread = await daemon.thread()
    const started = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'echo one', name: 'x' })
    await daemon.call('processes.wait', { id: started.id, for: 'exit', timeout: 10 })
    await daemon.dispatch('processes.restart', { id: started.id })
    const done = await daemon.call<{ outcome: string; process: ProcessInfo }>('processes.wait', { id: started.id, for: 'exit', timeout: 10 })
    expect(done).toMatchObject({ outcome: 'exited', process: { run: 2, state: 'exited', exitCode: 0 } })
    const all = await daemon.call<{ text: string; from: number; start: number }>('processes.read', { id: started.id, since: 0, plain: true })
    expect(all.text).toMatch(/^one\n── done in \d+s ──\n\n── run 2 · \d\d:\d\d ──\none\n── done in \d+s ──$/)
    const run = await daemon.call<{ text: string }>('processes.read', { id: started.id, lines: 5 })
    expect(run.text).toMatch(/^one\n── done in \d+s ──$/)
    // Its own output alone: the line Processes adds as it ends left out.
    const own = await daemon.call<{ text: string }>('processes.read', { id: started.id, plain: true, own: true })
    expect(own.text).toBe('one')
    await daemon.close()
  })

  it('says what a @process mention names: which process, whose, how it stands, and how to read it', async () => {
    const daemon = await testDaemon({ extensions: [processes, asker] })
    const thread = await daemon.thread()
    const other = await daemon.thread()
    const started = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'exit 2', name: 'build' })
    await daemon.call('processes.wait', { id: started.id, for: 'exit', timeout: 10 })
    const said = (from: string, id: string) => daemon.call<string>('asker.process', { thread: from, id })
    expect(await said(thread.id, started.id)).toBe(`process: "build", this thread's, failed (exit code 2). Read its output with process_logs (id: "${started.id}").`)
    expect(await said(other.id, started.id)).toBe(`process: "build", thread ${thread.id}'s, failed (exit code 2). Read its output with process_logs (id: "${started.id}").`)
    expect(await said(thread.id, 'p_00000000')).toBe('process: nothing')
    await daemon.close()
  })

  it('takes its processes back after the daemon restarts: one still running, one that ended meanwhile, one gone', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: [say('ok'), say('Noted the failure.')] })
    const thread = await daemon.thread('hi')
    const server = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'echo up; sleep 30', name: 'server', notify: 'failure' })
    const build = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 1; echo broke; exit 2', name: 'build' })
    const gone = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 30', name: 'gone', keep: true, owner: { folder: thread.cwd } })
    const file = join(daemon.dataDir, 'extensions', 'processes', 'processes.json')
    await daemon.restart({
      model: [say('Noted the failure.')],
      async whileStopped() {
        // The build ends while no daemon runs; the third's pid is taken as gone (as after a reboot): its start time no
        // longer matches.
        await daemon.until(async () => (await readFile(join(daemon.dataDir, 'extensions', 'processes', build.id, 'exit'), 'utf8').catch(() => '')) === '2\n', 'the build ended')
        const data = JSON.parse(await readFile(file, 'utf8')) as { processes: { id: string; pidStart?: string; pid?: number; kind?: string; url?: string }[] }
        const third = data.processes.find((p) => p.id === gone.id)!
        process.kill(-third.pid!, 'SIGKILL')
        third.pidStart = 'another process'
        // Kept before processes had a kind: given the one it'd be started as now.
        for (const p of data.processes) delete p.kind
        // And before they had several addresses: its one kept, with nothing printed to find it by.
        data.processes.find((p) => p.id === server.id)!.url = 'http://localhost:5173/'
        await writeFile(file, JSON.stringify(data))
      },
    })
    const byName = async () => Object.fromEntries((await list(daemon, thread.id)).map((p) => [p.name, p]))
    await daemon.until(async () => (await byName()).build?.state !== 'running', 'adopted')
    // Still running: the same process.
    expect((await byName()).server).toMatchObject({ state: 'running', pid: server.pid, kind: 'server', url: 'http://localhost:5173/', urls: ['http://localhost:5173/'] })
    expect((await byName()).gone).toMatchObject({ kind: 'server' })
    // Ended meanwhile: its exit file said how, and the thread hears of it.
    expect((await byName()).build).toMatchObject({ state: 'failed', exitCode: 2, whileAway: true })
    await daemon.until(async () => (await daemon.transcript(thread)).includes('while Superego was stopped'), 'the report', 10_000)
    // Gone, and `keep`: started again.
    await daemon.until(async () => (await byName()).gone?.run === 2 && (await byName()).gone?.state === 'running', 'started again')
    await daemon.dispatch('processes.stop', { id: server.id })
    await daemon.dispatch('processes.stop', { id: gone.id })
    expect(isRunning(server.pid!)).toBe(false)
    await daemon.close()
  })

  it('runs a process’s own restart action from its report’s Restart, with the thread told; defined again without it, Processes’ own', async () => {
    // Run, as an extension keeping a folder's dev command: it names its own action.
    const run = defineDaemonExtension({
      name: 'run', setup(superego) {
        superego.action(defineAction({ id: 'run.restart', title: 'Restart', thread: true, params: obj({ thread: opt(str()) }), run: () => null }))
        superego.method('run.define', (spec) => superego.dispatch('processes.define', spec) as Promise<Json>)
      },
    })
    const daemon = await testDaemon({ extensions: [processes, run], model: [say('Noted.')] })
    const thread = await daemon.thread()
    const spec = { owner: { folder: thread.cwd }, name: 'run', command: 'echo up; sleep 0.3; exit 1', keep: true, restartAction: 'run.restart' }
    expect(await daemon.call<ProcessInfo>('run.define', spec)).toMatchObject({ state: 'idle', kind: 'server', restartAction: 'run.restart', by: { extension: 'run' } })
    const crash = await daemon.dispatch<ProcessInfo>('processes.restart', { owner: spec.owner, name: 'run' })
    await daemon.until(async () => (await daemon.transcript(thread)).includes('From process [run]'), 'the report', 10_000)
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain(`"action":"run.restart","params":{"thread":"${thread.id}"}`)
    expect(transcript).not.toContain('"action":"processes.restart"')
    // Its definition put again without one: gone.
    const { restartAction: _, ...plainSpec } = spec
    expect((await daemon.call<ProcessInfo>('run.define', plainSpec)).restartAction).toBeUndefined()
    expect((await list(daemon, thread.id)).find((p) => p.id === crash.id)?.restartAction).toBeUndefined()
    await daemon.close()
  })

  it('takes a restart action only from an extension, for an action of its own: not from an agent’s shell, the command line or another extension', async () => {
    const tried = (name: string) => defineDaemonExtension({
      name, setup(superego) {
        superego.method(`${name}.try`, async ({ id, params }) => {
          try { await superego.dispatch(String(id), params as Record<string, unknown>); return 'done' } catch (error) {
            const { kind, message } = error as { kind?: string; message: string }
            return `${kind}: ${message}`
          }
        })
      },
    })
    const daemon = await testDaemon({ extensions: [processes, tried('run'), tried('other')] })
    const thread = await daemon.thread()
    const spec = (restartAction: string) => ({ thread: thread.id, name: 'dev', command: 'sleep 30', restartAction })
    // An agent in its own shell, as `superego do processes.start --restartAction thread.archive …` would.
    const shell = await connectSocket(daemon.socket)
    try {
      await shell.peer.call('hello', { client: 'superego-cli', version: PROTOCOL_VERSION, from: thread.id })
      for (const id of ['processes.start', 'processes.define']) {
        await expect(shell.peer.call('action.run', { id, params: spec('thread.archive'), exposure: 'cli' }))
          .rejects.toMatchObject({ kind: 'forbidden', message: expect.stringContaining('restartAction is for an extension') })
      }
    } finally { shell.socket.destroy() }
    // The user's command line, or a window: the same.
    await expect(daemon.dispatch('processes.define', spec('run.restart'))).rejects.toMatchObject({ kind: 'forbidden' })
    // Another extension naming Run's action, or the core's.
    expect(await daemon.call('other.try', { id: 'processes.start', params: spec('run.restart') }))
      .toBe("forbidden: restartAction must be an action of other's own (other.<name>), not run.restart.")
    expect(await daemon.call('other.try', { id: 'processes.define', params: spec('thread.archive') })).toMatch(/^forbidden: /)
    // Nothing was started or defined by any of them.
    expect(await list(daemon, thread.id)).toEqual([])
    // Its own: taken.
    expect(await daemon.call('run.try', { id: 'processes.define', params: spec('run.restart') })).toBe('done')
    await daemon.close()
  })

  it('refuses to start or define one while it’s switched off, saying so with `unavailable`', async () => {
    // Another extension, as Run is: what its dispatch fails with.
    const caller = defineDaemonExtension({
      name: 'caller',
      setup(superego) {
        superego.method('caller.try', async ({ id, params }) => {
          try { await superego.dispatch(String(id), params); return 'done' } catch (error) {
            const { kind, message } = error as { kind?: string; message: string }
            return `${kind}: ${message}`
          }
        })
      },
    })
    const daemon = await testDaemon({ extensions: [processes, caller] })
    const thread = await daemon.thread()
    const defined = await daemon.dispatch<ProcessInfo>('processes.define', { thread: thread.id, name: 'dev', command: 'sleep 30' })
    await daemon.dispatch('settings.set', { key: 'extensions.processes', value: false })
    const off = 'unavailable: Processes is switched off on this machine: turn it on in Settings → Extensions & MCP.'
    expect(await daemon.call('caller.try', { id: 'processes.define', params: { thread: thread.id, name: 'dev', command: 'sleep 30' } })).toBe(off)
    expect(await daemon.call('caller.try', { id: 'processes.start', params: { thread: thread.id, command: 'sleep 30' } })).toBe(off)
    expect(await daemon.call('caller.try', { id: 'processes.restart', params: { id: defined.id } })).toBe(off)
    await daemon.dispatch('settings.set', { key: 'extensions.processes', value: true })
    expect(await daemon.call('caller.try', { id: 'processes.define', params: { thread: thread.id, name: 'dev', command: 'sleep 30' } })).toBe('done')
    await daemon.close()
  })

  it("refuses a second of the same name while it runs, and keeps it when asked to", async () => {
    const daemon = await testDaemon({ extensions: [processes] })
    const thread = await daemon.thread()
    const first = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 30', name: 'w' })
    await expect(daemon.dispatch('processes.start', { thread: thread.id, command: 'sleep 30', name: 'w' })).rejects.toThrow(/running already/)
    expect(await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 30', name: 'w', ifRunning: 'keep' })).toMatchObject({ id: first.id, pid: first.pid })
    await daemon.dispatch('processes.stop', { thread: thread.id, name: 'w' })
    await daemon.dispatch('processes.remove', { id: first.id })
    expect(await list(daemon, thread.id)).toEqual([])
    await daemon.close()
  })

  it("takes what a reboot ended as gone, not failed: nobody's woken, and a `keep` one starts again", async () => {
    const daemon = await testDaemon({ extensions: [processes] })
    const thread = await daemon.thread()
    const server = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 30', name: 'server', notify: 'failure', keep: true })
    const build = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 30', name: 'build' })
    const file = join(daemon.dataDir, 'extensions', 'processes', 'processes.json')
    await daemon.restart({
      async whileStopped() {
        // The machine shut down: SIGTERM to all, each wrapper wrote 143; then it booted again.
        const data = JSON.parse(await readFile(file, 'utf8')) as { processes: { id: string; pid?: number; boot?: string }[] }
        for (const p of data.processes) {
          expect(p.boot).toBeTruthy()
          process.kill(-p.pid!, 'SIGKILL')
          p.boot = 'an earlier boot'
          await writeFile(join(daemon.dataDir, 'extensions', 'processes', p.id, 'exit'), '143\n')
        }
        await writeFile(file, JSON.stringify(data))
      },
    })
    const byName = async () => Object.fromEntries((await list(daemon, thread.id)).map((p) => [p.name, p]))
    await daemon.until(async () => (await byName()).server?.run === 2 && (await byName()).server?.state === 'running', 'the kept one started again')
    expect((await byName()).server).toMatchObject({ state: 'running' })
    expect((await byName()).build).toMatchObject({ state: 'lost' })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await daemon.transcript(thread)).not.toContain('From process')
    await daemon.dispatch('processes.stop', { id: server.id })
    expect(build.id).toBeTruthy()
    await daemon.close()
  })

  it('takes what ended by SIGTERM as the last daemon stopped (a logout) as gone, not failed', async () => {
    const daemon = await testDaemon({ extensions: [processes] })
    const thread = await daemon.thread()
    const build = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'echo started; sleep 30', name: 'build' })
    // Its shells have set their traps once its command runs: a SIGTERM before would end the wrapper with nothing written.
    expect(await daemon.call('processes.wait', { id: build.id, for: 'started', timeout: 60 })).toMatchObject({ outcome: 'matched' })
    await daemon.restart({
      async whileStopped() {
        // Ended with the session, as its wrapper says (143), after the daemon stopped.
        process.kill(-build.pid!, 'SIGTERM')
        await daemon.until(async () => (await readFile(join(daemon.dataDir, 'extensions', 'processes', build.id, 'exit'), 'utf8').catch(() => '')) === '143\n', 'its exit written')
      },
    })
    await daemon.until(async () => (await one(daemon, thread.id)).state !== 'running', 'taken back')
    expect(await one(daemon, thread.id)).toMatchObject({ state: 'lost', error: 'stopped as the session ended' })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await daemon.transcript(thread)).not.toContain('From process')
    await daemon.close()
  })

  it("puts an unreadable processes.json aside, says so, and finds what runs from each process's folder", async () => {
    const daemon = await testDaemon({ extensions: [processes] })
    const thread = await daemon.thread()
    const server = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'sleep 30', name: 'server', notify: 'never' })
    const dir = join(daemon.dataDir, 'extensions', 'processes')
    await daemon.restart({ async whileStopped() { await writeFile(join(dir, 'processes.json'), '{"processes": [') } })
    const trouble = await daemon.watch<string | null>(TROUBLE)
    expect(await trouble.until((t) => Boolean(t?.includes('Found')))).toMatch(/^processes\.json didn't read \(.+\), so what it held is gone for now: it's kept as .*processes\.json\.bad-\d+\. Found 1 process again from their folders\.$/)
    expect((await readdir(dir)).some((name) => /^processes\.json\.bad-\d+$/.test(name))).toBe(true)
    await daemon.until(async () => (await list(daemon, thread.id)).length === 1, 'found again')
    expect(await one(daemon, thread.id)).toMatchObject({ id: server.id, state: 'running', pid: server.pid })
    // It's kept again, and stops as before.
    expect(JSON.parse(await readFile(join(dir, 'processes.json'), 'utf8')).processes).toHaveLength(1)
    await daemon.dispatch('processes.stop', { id: server.id })
    expect(isRunning(server.pid!)).toBe(false)
    await daemon.dispatch('processes.dismiss', {})
    await trouble.until((t) => t === null)
    await daemon.close()
  })

  it('starts a failed `on-failure` one again after a daemon restart', async () => {
    const daemon = await testDaemon({ extensions: [processes] })
    const thread = await daemon.thread()
    const flaky = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: 'exit 1', name: 'flaky', restart: 'on-failure', notify: 'never' })
    await daemon.until(async () => (await one(daemon, thread.id)).state === 'failed', 'failed')
    // Restarted before its backoff (1s) is up: the next daemon starts it.
    await daemon.restart()
    await daemon.until(async () => (await one(daemon, thread.id)).run >= 2, 'started again', 10_000)
    await daemon.dispatch('processes.restart', { id: flaky.id }).catch(() => undefined)
    await daemon.close()
  })

  it('stops waking the agent once reports have woken it too often', async () => {
    const daemon = await testDaemon({ extensions: [processes], model: Array.from({ length: WAKES + 1 }, () => say('Noted.')) })
    const thread = await daemon.thread()
    for (let i = 0; i < WAKES + 1; i++) {
      const p = await daemon.dispatch<ProcessInfo>('processes.start', { thread: thread.id, command: `exit ${i + 1}`, name: `job${i}` })
      await daemon.until(async () => (await daemon.transcript(thread)).includes(`exited with ${i + 1}`), `report ${i + 1}`, 10_000)
      await daemon.idle(thread)
      expect(p.id).toBeTruthy()
    }
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain(`The agent wasn't woken: Processes woke it ${WAKES} times in the last hour, the most it may.`)
    expect(transcript.match(/Noted\./g)).toHaveLength(WAKES)
    await daemon.close()
  })
})
