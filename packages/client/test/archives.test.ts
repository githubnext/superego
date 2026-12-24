// A machine put away with what's on it (packages/daemon/src/away/archive.ts), over real links to a real daemon that is
// one, with a repository of its own: what's there is here before it's deleted, or it isn't deleted. Home stopped at each
// step, what's there changed at each, it gone at each; and the machine following its thread to the one that replaces it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectSocket, defineDaemonExtension } from '@superegotools/daemon'
import { type Caller, type Job, PROTOCOL_VERSION, type ThreadInfo } from '@superegotools/protocol'
import { box, type Home, home, linked, SHORT, talk, until, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace, repo: string
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
beforeEach(async () => {
  w = await workspace()
  repo = join(w.dir, 'farm')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {})
})
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

/** What an owner brings home of a VM's repository, as the real one does: asks about files, commits them, fetches every tip. */
async function vm(extensions: Parameters<typeof box>[2] = []) {
  const b = await box(w, 'box', extensions)
  const there = join(w.dir, 'vm')
  execFileSync('git', ['clone', '-q', repo, there], { stdio: 'ignore' })
  git(there, 'checkout', '-q', '-b', 'fix')
  git(there, 'commit', '-q', '--allow-empty', '-m', 'the fix')
  const v = {
    b, there,
    /** Called at each point, to break or change something then. */
    at: {} as Partial<Record<'archive' | 'archived' | 'print' | 'printed' | 'start' | 'stop' | 'delete', () => unknown>>,
    checkout: repo as string | undefined,
    /** What it says of the other repositories there. */
    others: [] as { checkout: string; commits: string[] }[],
    /** The machine itself: its Superego may be stopped while it runs. */
    up: true,
    archives: 0,
    dirty: () => git(there, 'status', '--porcelain'),
    print() {
      const files = v.dirty().split('\n').filter(Boolean).map((line) => line.slice(3))
      return createHash('sha256').update(git(there, 'for-each-ref')).update(git(there, 'rev-parse', 'HEAD')).update(JSON.stringify(files.map((f) => [f, readFileSync(join(there, f), 'utf8')]))).digest('hex')
    },
  }
  Object.assign(b.owner, {
    async look() { b.asked.push('look'); return b.gone ? 'gone' : v.up ? 'running' : 'stopped' },
    async start() { b.asked.push('start'); await v.at.start?.(); v.up = true; await b.start() },
    async stop() { b.asked.push('stop'); await v.at.stop?.(); v.up = false; await b.stop() },
    async delete() { b.asked.push('delete'); await v.at.delete?.(); await b.stop(); b.gone = true },
    async print(_machine: string, { last }: { last: boolean }) {
      b.asked.push(`print ${last}`)
      if (last) await b.stop()
      await v.at.print?.()
      const print = v.print()
      await v.at.printed?.()
      return print
    },
    async archive(_at: unknown, job: Parameters<typeof b.owner.archive>[1]) {
      v.archives++
      await v.at.archive?.()
      const files = v.dirty()
      if (files) {
        const items = files.split('\n').map((line) => line.slice(3))
        const choice = await job.ask({ id: `dirty:${v.print()}`, title: `Commit ${items.length} file${items.length === 1 ? '' : 's'} before archiving?`, items, dialog: true, choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them' }, { id: 'commit', label: 'Commit and archive' }] })
        if (choice === 'commit') { git(there, 'add', '-A'); git(there, 'commit', '-q', '-m', 'the rest') }
      }
      job.step('Bringing fix to this computer')
      const commits = [...new Set([...git(there, 'for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/tags').split('\n'), git(there, 'rev-parse', 'HEAD')])]
      if (v.checkout) git(v.checkout, 'fetch', '-q', there, 'fix:refs/heads/fix')
      const print = v.print()
      await v.at.archived?.()
      if (!v.checkout && await job.ask({ id: `nowhere:${print}`, title: 'These branches have nowhere to go here', items: ['fix'], dialog: true, choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them' }] }) !== 'delete') throw new Error('unreachable')
      return { print, checkouts: [...(v.checkout ? [{ checkout: v.checkout, commits }] : []), ...v.others], ended: { title: 'fix is on this computer', detail: '1 commit.', next: { cwd: repo } } }
    },
  } satisfies Partial<typeof b.owner>)
  return v
}
type Vm = Awaited<ReturnType<typeof vm>>

const jobOf = (h: Home): Job | undefined => {
  const id = h.away.store.all<{ id: string }>('SELECT id FROM jobs')[0]?.id
  return id ? h.away.local.jobs.get(id) : undefined
}
const answer = (h: Home, choice: string) => { const { id, token } = jobOf(h)!; return h.away.local.jobs.answer({ job: id, token, choice }) }
const state = (h: Home, what: Job['state']) => until(() => jobOf(h)?.state === what, `the job to be ${what} (it's ${JSON.stringify(jobOf(h))})`)
const over = async (h: Home, id: string, at = '') => {
  await until(() => !jobOf(h) && !h.away.machines.has(id), `it to be over ${at}`).catch((error: Error) => { throw new Error(`${error.message}: ${JSON.stringify([jobOf(h), h.away.machines.entry(id), h.away.store.all('SELECT * FROM archives')])}`) })
}
/** Home, the machine linked to, and its thread. */
async function begin(v: Vm) {
  const h = await home(w, v.b.owner)
  const id = await linked(h, v.b, 'start.1')
  const thread = await talk(h, id, 'Fix the seeds')
  h.away.store.transaction(() => h.away.machines.change(id, { thread }))
  v.b.asked.length = 0
  return { h, id, thread }
}
const again = async (v: Vm) => { const h = await home(w, v.b.owner); h.away.local.resume(); return h }
const archive = (h: Home, id: string, thread: string) => h.call(id, 'thread.archive', { thread })

it('is archived with its thread: files asked about, branches and every conversation here, and only then deleted', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  const lane = await talk(h, id, 'A lane', { parent: thread })
  const old = await talk(h, id, 'An old one')
  await h.call(id, 'thread.archive', { thread: old })
  const daemon = v.b.daemon.machine.id
  writeFileSync(join(v.there, 'wheel.mjs'), 'golden')
  expect(await archive(h, id, thread)).toEqual({ notes: {} })
  await state(h, 'asking')
  expect(jobOf(h)).toMatchObject({ what: 'archive', title: 'Commit 1 file before archiving?', items: ['wheel.mjs'], dialog: true })
  // Asked again, by another window: the same job. Nothing's written there meanwhile, and all is read.
  await archive(h, id, thread)
  expect(h.away.store.all('SELECT id FROM jobs')).toHaveLength(1)
  await expect(h.call(id, 'thread.send', { thread, text: 'more' })).rejects.toMatchObject({ kind: 'busy', message: 'Archiving…' })
  expect(await h.call(id, 'thread.list')).toHaveLength(2)
  const { token, id: job } = jobOf(h)!
  const two = await Promise.allSettled(['commit', 'delete'].map((choice) => h.away.local.jobs.answer({ job, token, choice })))
  expect(two.map((t) => t.status)).toEqual(['fulfilled', 'rejected'])
  await over(h, id)
  expect(git(repo, 'log', '--format=%s', 'fix').split('\n')).toEqual(['the rest', 'the fix', 'first'])
  // Deleted last: after the last look, stopped first.
  expect(v.b.asked.filter((a) => a !== 'look')).toEqual(['print true', 'stop', 'delete'])
  const kept = `kept.${daemon}.${thread}`
  expect(h.away.local.where({ machine: id, thread })).toEqual({ machine: 'local', thread: kept })
  const threads = h.away.copies.threads('')
  expect(threads.map((t) => t.title).sort()).toEqual(['A lane', 'An old one', 'Fix the seeds'])
  expect(threads.find((t) => t.id === kept)).toMatchObject({ archived: true, copy: { ended: { title: 'fix is on this computer', detail: '1 commit. The VM is deleted.', next: { cwd: repo } } } })
  expect(threads.find((t) => t.title === 'A lane')).toMatchObject({ id: `kept.${daemon}.${lane}`, parent: kept })
  const draft = await h.away.synthetic.answer('thread.handoffDraft', { thread: kept }, {})!.answer() as { prompt: string }
  expect(draft).toMatchObject({ title: 'Fix the seeds (handoff)', cwd: repo })
  expect(draft.prompt).toContain('Fix the seeds')
  await h.away.local.forget(kept)
  expect(h.away.local.where({ machine: id, thread })).toBeNull()
})

it('keeps the machine and its thread when anything fails, and both go on as they were', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  // A commit nobody brought home: on main, where nobody looks.
  git(v.there, 'checkout', '-q', 'main'); git(v.there, 'commit', '-q', '--allow-empty', '-m', 'on main'); git(v.there, 'checkout', '-q', 'fix')
  const lost = git(v.there, 'rev-parse', 'main')
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)).toMatchObject({ title: `Not archived: Commit ${lost.slice(0, 10)} isn't in any branch in ${repo}`, detail: 'The VM is kept.', choices: [{ id: 'again' }, { id: 'keep', label: 'Keep working', cancel: true }] })
  // One that's only a remote's, or a ref of ours, isn't the user's own.
  git(repo, 'fetch', '-q', v.there, 'main:refs/superego/x', 'main:refs/remotes/vm/main')
  await answer(h, 'again')
  await state(h, 'failed')
  // On a detached head, it's a commit like any.
  git(repo, 'branch', 'brought', lost)
  git(v.there, 'checkout', '-q', '--detach'); git(v.there, 'commit', '-q', '--allow-empty', '-m', 'on none')
  await answer(h, 'again')
  await state(h, 'failed')
  expect(jobOf(h)!.title).toContain(git(v.there, 'rev-parse', 'HEAD').slice(0, 10))
  v.at.archive = () => { throw new Error('git worktree list exited 128') }
  await answer(h, 'again')
  await until(() => jobOf(h)?.title === 'Not archived: git worktree list exited 128')
  await answer(h, 'keep')
  await until(() => !jobOf(h))
  expect(h.away.machines.get(id)).toMatchObject({ thread })
  expect(h.away.machines.get(id)?.reserved).toBeUndefined()
  await h.call(id, 'thread.send', { thread, text: 'go on' })
  expect(v.b.asked).not.toContain('delete')
  expect(v.b.asked).not.toContain('print true')
})

it('starts over when what is there changed since it was brought home, or before the last look; and says so if it never settles', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  // Changed once it was all brought: seen by the last look, asked about anew.
  v.at.print = () => { delete v.at.print; writeFileSync(join(v.there, 'late.mjs'), 'one') }
  await archive(h, id, thread)
  await state(h, 'asking')
  expect(jobOf(h)!.items).toEqual(['late.mjs'])
  expect(v.b.asked.filter((a) => a !== 'look')).toEqual(['print true', 'start'])
  // What was stopped is back.
  expect(v.b.running).toBe(true)
  // Changed again as it's asked: the answer was for what it held then.
  writeFileSync(join(v.there, 'late.mjs'), 'two')
  await answer(h, 'delete')
  await until(() => v.archives === 3)
  await state(h, 'asking')
  // A commit made between the two.
  v.at.archived = () => { delete v.at.archived; git(v.there, 'commit', '-q', '--allow-empty', '-m', 'late commit') }
  await answer(h, 'commit')
  await over(h, id)
  expect(git(repo, 'log', '--format=%s', 'fix').split('\n').slice(0, 2)).toEqual(['late commit', 'the rest'])
})

it('says so when what is there never settles, and has it back up', async () => {
  const v = await vm()
  let n = 0
  Object.assign(v.b.owner, { async archive() { return { print: 'as it was', checkouts: [], ended: { title: 'x' } } }, async print() { await v.b.stop(); return `other ${n++}` } })
  const { h, id, thread } = await begin(v)
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)!.title).toBe("Not archived: What's on the VM keeps changing")
  expect(n).toBe(3)
  expect(v.b.running).toBe(true)
  await answer(h, 'keep')
  await until(() => !jobOf(h))
  expect(await h.call<ThreadInfo[]>(id, 'thread.list')).toHaveLength(1)
})

it('waits for nothing at work there: a thread working as it is asked for, or by the last look', async () => {
  let hold: Promise<void> | undefined
  const v = await vm([defineDaemonExtension({ name: 'hold', setup(s) { s.beforeSend(async () => { await hold }) } })])
  const { h, id, thread } = await begin(v)
  let release!: () => void
  // Sent there by itself, as a schedule there does: by the time of the last look.
  const direct = async () => {
    hold = new Promise((resolve) => { release = resolve })
    const { peer, socket } = await connectSocket(join(w.dir, 'box.sock'))
    w.cleanups.push(() => socket.destroy())
    await peer.call('hello', { client: 'test', version: PROTOCOL_VERSION })
    void peer.call('thread.send', { thread, text: 'by itself' }).catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  v.at.archived = direct
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)!.title).toBe('Not archived: “Fix the seeds” is working on the VM')
  delete v.at.archived
  release()
  await until(async () => (await h.call<ThreadInfo[]>(id, 'thread.list')).every((t) => t.status.state === 'done'))
  await answer(h, 'again')
  await over(h, id)
  // What it did meanwhile is in its copy.
  expect(JSON.stringify(h.away.copies.view('', h.away.copies.threads('')[0]!.id).entries)).toContain('by itself')
})

it('goes on where home stopped, whichever step it was at: nothing deleted that is not here, one machine deleted once', async () => {
  for (const step of ['archive', 'asking', 'print', 'printed', 'stop', 'delete'] as const) {
    const v = await vm()
    let { h, id, thread } = await begin(v)
    if (step === 'asking') writeFileSync(join(v.there, 'a.mjs'), 'x')
    let reached = false
    if (step !== 'asking') v.at[step] = () => { reached = true; return new Promise((_, fail) => { setTimeout(() => fail(new Error('home stopped')), 400) }) }
    await archive(h, id, thread)
    if (step === 'asking') await state(h, 'asking')
    else await until(() => reached, `it to be at ${step}`)
    const forward = step === 'stop' || step === 'delete'
    expect(h.away.copies.threads('').length, step).toBe(forward ? 1 : 0)
    await h.close()
    v.at = {}
    if (!forward) expect(v.b.asked).not.toContain('delete')
    h = await again(v)
    if (step === 'asking') { await state(h, 'asking'); await answer(h, 'delete') }
    await over(h, id, step)
    expect(h.away.copies.threads('')).toMatchObject([{ title: 'Fix the seeds', copy: { ended: { detail: '1 commit. The VM is deleted.' } } }])
    expect(git(repo, 'log', '-1', '--format=%s', 'fix')).toBe('the fix')
    await h.close()
    await v.b.stop()
    git(repo, 'branch', '-D', 'fix')
    execFileSync('rm', ['-rf', v.there, join(w.dir, 'home'), join(w.dir, 'box')])
  }
}, 60_000)

it('kept after what was there was stopped for the last look, has it put back; and once it is being deleted, only goes forward', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  let printing!: () => void
  const held = new Promise<void>((resolve) => { printing = resolve })
  let reached = false
  v.at.print = async () => { reached = true; await held }
  await archive(h, id, thread)
  await until(() => reached)
  const kept = answer(h, 'keep')
  printing()
  await kept
  await until(() => !jobOf(h))
  expect(v.b.running).toBe(true)
  await until(() => h.state(id) === 'connected')
  await h.call(id, 'thread.rename', { thread, title: 'Go on' })

  // The provider can't delete it, then says nothing of having done so.
  let tries = 0
  v.at = { delete: () => { tries++; if (tries === 1) throw new Error('500'); v.b.gone = true; throw new Error('timed out') } }
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)).toMatchObject({ what: 'delete', title: "The VM isn't deleted yet", detail: '500', choices: [{ id: 'again' }] })
  expect(h.away.store.all('SELECT thread FROM jobs')).toEqual([{ thread: h.away.copies.threads('')[0]!.id }])
  // It doesn't cost meanwhile.
  expect(v.up).toBe(false)
  await answer(h, 'again')
  await over(h, id)
  expect(tries).toBe(2)
})

it('gone at its provider, there is nothing to delete, and what is here of it is kept', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  writeFileSync(join(v.there, 'a.mjs'), 'x')
  await archive(h, id, thread)
  await state(h, 'asking')
  v.b.gone = true
  await v.b.stop()
  await over(h, id)
  expect(h.away.copies.threads('')).toMatchObject([{ title: 'Fix the seeds', copy: { ended: { title: 'The VM is gone' } } }])
  expect(h.away.store.all('SELECT * FROM archives')).toEqual([])
})

it('deletes nothing with messages waiting: taken back with the thread, or it stays', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params) VALUES (?, ?, ?, ?, ?)', id, thread, 'm1', 1, JSON.stringify({ text: 'And the shop' }))
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)).toMatchObject({ title: "Not archived: A message wasn't sent", choices: [{ id: 'again' }, { id: 'back' }, { id: 'keep' }] })
  await answer(h, 'back')
  await over(h, id)
  const kept = h.away.copies.threads('')[0]!.id
  expect(h.away.machines.held({ machine: 'local', thread: kept })).toMatchObject([{ id: 'm1', text: 'And the shop', failed: expect.stringContaining("wasn't sent") }])
})

it('deletes a kept machine the same way, asking about commits with nowhere to go here', async () => {
  const v = await vm()
  const h = await home(w, v.b.owner)
  const id = await linked(h, v.b)
  await talk(h, id, 'One'); await talk(h, id, 'Two')
  v.checkout = undefined
  await h.away.machines.remove(id, null)
  await state(h, 'asking')
  expect(h.away.store.all('SELECT machine, thread FROM jobs')).toEqual([{ machine: id, thread: '' }])
  expect(jobOf(h)).toMatchObject({ what: 'delete', title: 'These branches have nowhere to go here', choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete' }] })
  await answer(h, 'cancel')
  await until(() => !jobOf(h))
  expect(h.away.machines.get(id)?.reserved).toBeUndefined()
  await h.away.machines.remove(id, null)
  await state(h, 'asking')
  // Another project's repository there, too: each commit is looked for in its own checkout here.
  const shop = join(w.dir, 'shop')
  execFileSync('git', ['init', '-q', '-b', 'main', shop])
  git(shop, 'commit', '-q', '--allow-empty', '-m', 'the shop')
  const prices = git(shop, 'rev-parse', 'HEAD')
  v.others = [{ checkout: repo, commits: [prices] }]
  await answer(h, 'delete')
  await state(h, 'failed')
  expect(jobOf(h)!.title).toBe(`Not deleted: Commit ${prices.slice(0, 10)} isn't in any branch in ${repo}`)
  // Nor is an answer that leaves out what it brought taken for nothing to check.
  v.others = [{ checkout: shop } as never]
  await answer(h, 'again')
  await until(() => jobOf(h)?.title === "Not deleted: vms didn't say where it brought what")
  v.others = [{ checkout: repo, commits: [git(repo, 'rev-parse', 'HEAD')] }, { checkout: shop, commits: [prices] }]
  await answer(h, 'again')
  await over(h, id)
  expect(h.away.copies.threads('').map((t) => t.title).sort()).toEqual(['One', 'Two'])
  for (const { copy } of h.away.copies.threads('')) expect(copy?.ended?.detail).toBe('1 commit. The VM is deleted.')
})

it('waits for its extension, and goes on by itself once it is back', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  v.at.archive = () => { delete v.at.archive; h.release!(); return new Promise((_, fail) => setTimeout(() => fail(new Error('torn down')), 20)) }
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)!.title).toBe("Not archived: vms isn't on")
  h.away.own('vms', v.b.owner, [])
  await over(h, id)
})

it("is the user's alone to archive with its machine, however it is asked for", async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  const asked = (caller: Caller, method = 'thread.archive', params: object = { thread }) => h.relay.connect(() => {}).call(id, method, params, caller)
  for (const caller of [{ from: '7' }, { extension: 'x' }]) {
    await expect(asked(caller)).rejects.toMatchObject({ kind: 'consent' })
    await expect(asked(caller, 'action.run', { id: 'thread.archive', params: { thread } })).rejects.toMatchObject({ kind: 'consent' })
  }
  await expect(asked({}, 'action.run', { id: 'thread.archive', params: { thread }, exposure: 'outside' })).rejects.toMatchObject({ kind: 'consent' })
  expect(jobOf(h)).toBeUndefined()
  // A lane there is archived there, by anyone who may.
  const lane = await talk(h, id, 'A lane', { parent: thread })
  await asked({ from: '7' }, 'thread.archive', { thread: lane })
  expect(jobOf(h)).toBeUndefined()
  await asked({}, 'action.run', { id: 'thread.archive', params: { thread }, exposure: 'cli' })
  await over(h, id)
})

it('follows its thread to the one that takes its place, over a lost answer and a restart', async () => {
  const v = await vm()
  let { h, id, thread } = await begin(v)
  const { created } = await h.call<{ created: ThreadInfo }>(id, 'thread.replace', { thread, prompt: 'Afresh' })
  expect(h.away.machines.get(id)!.thread).toBe(created.id)
  await until(async () => (await h.call<ThreadInfo[]>(id, 'thread.list')).every((t) => t.status.state === 'done'))
  let { thread: next } = await h.call<{ thread: string }>(id, 'action.run', { id: 'thread.handoff', params: { thread: created.id }, exposure: 'cli' })
  expect(h.away.machines.get(id)!.thread).toBe(next)
  await until(async () => (await h.call<ThreadInfo[]>(id, 'thread.list')).every((t) => t.status.state === 'done'))
  // One it wouldn't take goes along, to be taken back there.
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params, failed) VALUES (?, ?, ?, ?, ?, ?)', id, next, 'm1', 1, JSON.stringify({ text: 'Too long' }), 'Refused')
  next = (await h.call<{ created: ThreadInfo }>(id, 'thread.replace', { thread: next })).created.id
  expect(h.away.machines.get(id)!.thread).toBe(next)
  expect(h.away.machines.held({ machine: id, thread: next })).toMatchObject([{ id: 'm1', failed: 'Refused' }])
  await h.call(id, 'thread.withdraw', { thread: next, submission: 'm1' })
  // One refused leaves it as it is.
  await expect(h.call(id, 'thread.replace', { thread: next, profile: 'nope' })).rejects.toThrow()
  expect(h.away.machines.get(id)!.thread).toBe(next)
  expect(h.away.store.all('SELECT * FROM successions')).toEqual([])

  // Asked for, and home stopped before it heard: written down first, it's asked again as the machine's linked to.
  h.away.store.run('INSERT INTO successions (machine, thread, method, params, caller) VALUES (?, ?, ?, ?, ?)', id, next, 'thread.replace', JSON.stringify({ thread: next, prompt: 'Once more', requestId: 'r9' }), '{}')
  await h.close()
  h = await again(v)
  await until(() => h.away.machines.get(id)!.thread !== next, 'it to follow')
  const last = h.away.machines.get(id)!.thread!
  await until(async () => (await h.call<ThreadInfo[]>(id, 'thread.list')).every((t) => t.status.state === 'done'))
  expect(await h.call<ThreadInfo[]>(id, 'thread.list')).toMatchObject([{ id: last }, { id: created.id }])
  await archive(h, id, last)
  await over(h, id)
  expect(h.away.copies.threads('')).toHaveLength(5)
})

it("follows a handoff whose message was refused: the machine is its successor's", async () => {
  let refuse = false
  const v = await vm([defineDaemonExtension({ name: 'reject', setup(s) { s.beforeSend(() => { if (refuse) throw new Error('Not sent') }) } })])
  const { h, id, thread } = await begin(v)
  refuse = true
  const { thread: next, refused } = await h.call<{ thread: string; refused?: string }>(id, 'thread.handoff', { thread })
  expect(refused).toMatch(/Not sent/)
  expect(h.away.machines.get(id)!.thread).toBe(next)
  expect(h.away.store.all('SELECT * FROM successions')).toEqual([])
})

it('is not deleted while a thread asked for there may be starting', async () => {
  const v = await vm()
  const h = await home(w, v.b.owner)
  const id = await linked(h, v.b)
  h.away.store.run("INSERT INTO starts (id, at, title, cwd, params, place, owned, words, phase, machine) VALUES ('start.9', 1, 'x', '/', '{}', ?, 0, '{}', 'issued', ?)", id, id)
  await expect(h.away.machines.remove(id, null)).rejects.toMatchObject({ kind: 'busy' })
  // Nor while one's on its way there; one that failed and waits on the user is in nobody's way.
  h.away.store.run("UPDATE starts SET phase = 'making'")
  h.away.store.run("INSERT INTO jobs (id, machine, thread, what, token, running, shown) VALUES ('start.9', 'local', 'start.9', 'start', 't', '{}', ?)", JSON.stringify({ state: 'running', title: 'x', since: 1 }))
  await expect(h.away.machines.remove(id, null)).rejects.toMatchObject({ kind: 'busy' })
  expect(h.away.machines.get(id)?.reserved).toBeUndefined()
})

it('is let go of by an owner that never answers: kept working at once, or failed in its time, and nothing it says later counts', async () => {
  const v = await vm()
  let finish!: (brought: never) => void
  let handlers = 0
  const deaf = () => { handlers++; return new Promise<never>((resolve) => { finish = resolve }) }
  const real = v.b.owner.archive
  v.b.owner.archive = deaf
  const h = await home(w, v.b.owner, SHORT, { archiving: 600, settling: 50 })
  const id = await linked(h, v.b, 'start.1')
  const thread = await talk(h, id, 'Fix the seeds')
  h.away.store.transaction(() => h.away.machines.change(id, { thread }))
  await archive(h, id, thread)
  await until(() => handlers === 1)
  await answer(h, 'keep')
  await until(() => !jobOf(h), 'it to be kept')
  await h.call(id, 'thread.rename', { thread, title: 'Go on' })
  // While the first is still at it, no other's begun beside it.
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)!.title).toContain("hasn't stopped")
  expect(handlers).toBe(1)
  finish({ print: 'x', checkouts: [], ended: { title: 'late' } } as never)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(jobOf(h)!.state).toBe('failed')
  // Past its time, it's a failure.
  await answer(h, 'again')
  await until(() => handlers === 2)
  await state(h, 'failed')
  expect(jobOf(h)!.title).toContain("didn't answer in")
  finish({ print: 'x', checkouts: [], ended: { title: 'late' } } as never)
  v.b.owner.archive = real
  await new Promise((resolve) => setTimeout(resolve, 20))
  await answer(h, 'again')
  await over(h, id)
})

it("doesn't hold the machine for a thread that hangs as it's started over or handed off, and follows it once it's done", async () => {
  for (const method of ['thread.replace', 'thread.handoff'] as const) {
    let hold: Promise<void> | undefined
    const v = await vm([defineDaemonExtension({ name: 'hold', setup(s) { s.beforeSend(async () => { await hold }) } })])
    const h = await home(w, v.b.owner, SHORT, { answering: 150, askAgain: [50] })
    const id = await linked(h, v.b, 'start.1')
    const thread = await talk(h, id, 'Fix the seeds')
    h.away.store.transaction(() => h.away.machines.change(id, { thread }))
    let release!: () => void
    hold = new Promise((resolve) => { release = resolve })
    await expect(h.call(id, method, { thread, ...(method === 'thread.replace' ? { prompt: 'Afresh' } : {}) })).rejects.toMatchObject({ kind: 'undecided' })
    // The machine's free for what else is to be done with it.
    let free = false
    await Promise.race([h.away.machines.exclusive(id, async () => { free = true }), new Promise((resolve) => setTimeout(resolve, 1_000))])
    expect(free, method).toBe(true)
    release()
    await until(() => h.away.machines.get(id)!.thread !== thread, 'it to follow')
    expect(h.away.store.all('SELECT * FROM successions')).toEqual([])
    const threads = await h.call<ThreadInfo[]>(id, 'thread.list')
    // Asked for more than once, made once.
    expect(threads.filter((t) => t.id !== thread)).toMatchObject([{ id: h.away.machines.get(id)!.thread }])
    await h.close()
    await v.b.stop()
    execFileSync('rm', ['-rf', v.there, join(w.dir, 'home'), join(w.dir, 'box')])
  }
}, 30_000)
