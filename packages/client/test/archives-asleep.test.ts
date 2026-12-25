// A machine that sleeps, put away without being woken (packages/daemon/src/away/archive.ts): by what its owner packed as it
// went to sleep, where it's certain it still holds; woken, and all done as ever, wherever it isn't. Whatever is done there,
// and whenever, around the packing and the stop: it's here before the machine is deleted.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ThreadInfo } from '@superegotools/protocol'
import { answer, git, jobOf, over, packs, state, vm as makeVm, type Vm } from './archived-vm.ts'
import { type Home, home, linked, SHORT, talk, until, workspace, type Workspace } from './owned-machines.ts'

let w: Workspace, repo: string
beforeEach(async () => {
  w = await workspace()
  repo = join(w.dir, 'farm')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
  for (const say of ['error', 'warn'] as const) vi.spyOn(console, say).mockImplementation(() => {})
})
afterEach(async () => { await w.end(); vi.restoreAllMocks() })

const vm = async () => { const v = await makeVm(w, repo); packs(v, repo); return v }
/** Home, the machine linked to, and its thread (none: a kept one's). `said`: all its job showed, in order. */
async function begin(v: Vm, { kept = false, times = SHORT } = {}) {
  const h = await home(w, v.b.owner, times)
  const id = await linked(h, v.b, kept ? undefined : 'start.1')
  const thread = await talk(h, id, 'Fix the seeds')
  if (!kept) h.away.store.transaction(() => h.away.machines.change(id, { thread }))
  v.b.asked.length = 0
  return { h, id, thread, said: listen(h) }
}
function listen(h: Home) {
  const said: string[] = []
  h.away.local.jobs.onChange(() => { const job = jobOf(h); const now = job && [job.title, job.detail].filter(Boolean).join(': '); if (now && said.at(-1) !== now) said.push(now) })
  return said
}
const asleep = (h: Home, id: string) => until(() => h.away.store.all<{ state: string }>('SELECT state FROM machines WHERE id = ?', id)[0]?.state === 'asleep', 'it to sleep')
const sleep = async (h: Home, id: string) => { await h.away.sleep('vms', id); await asleep(h, id) }
const archive = (h: Home, id: string, thread: string) => h.call(id, 'thread.archive', { thread })
/** What it was asked since it was asleep, but for looks. */
const since = (v: Vm) => v.b.asked.filter((a) => a !== 'look')
/** Taken down whole, for another in the same test. */
async function clear(h: Home, v: Vm) {
  await h.close()
  await v.b.stop()
  for (const ref of git(repo, 'for-each-ref', '--format=%(refname)').split('\n').filter((ref) => ref !== 'refs/heads/main')) git(repo, 'update-ref', '-d', ref)
  execFileSync('rm', ['-rf', v.there, join(w.dir, 'home'), join(w.dir, 'box')])
}

it('is put away asleep: its branch and every conversation here, never started, and its row never says it is', async () => {
  const v = await vm()
  const { h, id, thread, said } = await begin(v)
  const lane = await talk(h, id, 'A lane', { parent: thread })
  const old = await talk(h, id, 'An old one')
  await h.call(id, 'thread.archive', { thread: old })
  const transports = v.b.transports().length
  await sleep(h, id)
  // Nothing of it is the user's to see until then.
  expect(git(repo, 'branch', '--list', '--all')).toBe('* main')
  expect(since(v)).toEqual(['pack', 'stop packed'])
  v.b.asked.length = 0
  await archive(h, id, thread)
  await over(h, id)
  expect(since(v)).toEqual(['slept', 'archive packed', 'slept', 'delete'])
  expect(v.b.transports()).toHaveLength(transports)
  expect(git(repo, 'log', '--format=%s', 'fix').split('\n')).toEqual(['the fix', 'first'])
  expect(h.away.copies.threads('').map((t) => t.title).sort()).toEqual(['A lane', 'An old one', 'Fix the seeds'])
  expect(h.away.copies.threads('').find((t) => t.title === 'Fix the seeds')).toMatchObject({ archived: true, copy: { ended: { title: 'fix is on this computer', detail: '1 commit. The VM is deleted.' } } })
  expect(JSON.stringify(h.away.copies.view('', h.away.local.where({ machine: id, thread: lane })!.thread).entries)).toContain('A lane')
  expect(said).toEqual(['Archiving', 'Archiving: Checking what the VM went to sleep with', 'Archiving: Bringing fix to this computer', 'Deleting the VM'])
})

it('asks at once about what isn’t committed: deleted, it’s never woken; committed, it’s woken and done as ever, asked once', async () => {
  for (const choice of ['delete', 'commit']) {
    const v = await vm()
    const { h, id, thread, said } = await begin(v)
    writeFileSync(join(v.there, 'wheel.mjs'), 'golden')
    await sleep(h, id)
    await archive(h, id, thread)
    await state(h, 'asking')
    expect(jobOf(h)).toMatchObject({ title: 'Commit 1 file before archiving?', items: ['wheel.mjs'] })
    expect(v.up).toBe(false)
    await answer(h, choice)
    await over(h, id, choice)
    expect(v.b.asked.includes('start'), choice).toBe(choice === 'commit')
    expect(said.filter((s) => s.includes('Waking')).length, choice).toBe(choice === 'commit' ? 1 : 0)
    expect(said.filter((s) => s.startsWith('Commit '))).toHaveLength(1)
    expect(git(repo, 'log', '-1', '--format=%s', 'fix')).toBe(choice === 'commit' ? 'the rest' : 'the fix')
    await clear(h, v)
  }
})

it('is woken, and it’s all done as ever, wherever it isn’t certain it’s as it went to sleep', async () => {
  const late = (v: Vm) => git(v.there, 'commit', '-q', '--allow-empty', '-m', 'behind home’s back')
  const cases: Record<string, { before?(v: Vm, h: Home, id: string): unknown; asleep?(v: Vm, h: Home, id: string, thread: string): unknown; last?: string }> = {
    'an owner that packs nothing': { before: (v) => { v.b.owner.pack = async () => undefined } },
    'an owner that can’t say which sleep it’s in': { before: (v) => { delete (v.b.owner as Partial<typeof v.b.owner>).slept } },
    'an older owner': { before: (v) => { delete (v.b.owner as Partial<typeof v.b.owner>).pack } },
    'a file that can’t be read': { before: (v) => { v.at.pack = () => { throw new Error("couldn't read a file") } } },
    'packing that never ends': { before: (v) => { v.at.pack = () => new Promise(() => {}) } },
    'something of the user’s still running': { before: (v) => { v.busy = true } },
    'a copy that’s behind': { before: (v, h, id) => { const real = v.b.owner.stop; v.b.owner.stop = async (...args) => { const answer = await real(...args); h.away.store.run('UPDATE copies SET behind = ? WHERE machine = ?', 'Copying it took too long', id); return answer } } },
    'started behind home’s back, and stopped again': { asleep: (v) => { v.up = true; late(v); v.pause() }, last: 'behind home’s back' },
    'running behind home’s back': { asleep: (v) => { v.up = true; late(v) }, last: 'behind home’s back' },
    'a provider that doesn’t say': { asleep: (v) => { v.at.slept = () => { throw new Error('503') } } },
    'started and stopped to put its deletion off': { asleep: (_v, h, id) => h.away.refresh('vms', id) },
    'an owner that fails at it': { asleep: (v) => { v.at.archive = () => { delete v.at.archive; throw new Error('git fetch exited 128') } } },
    'commits that aren’t here any more': { asleep: (v) => { v.at.archived = () => { delete v.at.archived; git(repo, 'branch', '-f', 'fix', 'main') } } },
    'started as the user was asked': { asleep: (v) => { v.at.archived = () => { delete v.at.archived; v.up = true; late(v); v.pause() } }, last: 'behind home’s back' },
  }
  for (const [name, { before, asleep: then, last = 'the fix' }] of Object.entries(cases)) {
    const v = await vm()
    const { h, id, thread, said } = await begin(v, { times: { ...SHORT, pack: 300 } })
    await before?.(v, h, id)
    await sleep(h, id)
    await then?.(v, h, id, thread)
    v.b.asked.length = 0
    await archive(h, id, thread)
    await over(h, id, name)
    expect(since(v), name).toContain('start')
    expect(since(v).slice(-3), name).toEqual(['print true', 'stop', 'delete'])
    expect(said.join('\n'), name).toContain('Waking the VM')
    expect(git(repo, 'log', '-1', '--format=%s', 'fix'), name).toBe(last)
    await clear(h, v)
  }
}, 60_000)

it('one that dozed off by itself is woken: nobody looked at it as it did', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  await sleep(h, id)
  await h.away.machines.wake(id)
  // Up again: what was packed is of a sleep that's over.
  expect(h.away.store.all('SELECT packed FROM machines')).toEqual([{ packed: null }])
  // Archive as soon as the machine dozes off, before the deferred check for work
  // that should wake it. That check sees it waking and mustn't start it too.
  v.b.asked.length = 0
  let requested: Promise<unknown> | undefined
  h.away.machines.onEvent((machine, method) => {
    if (machine === id && method === '$away' && h.state(id) === 'asleep') requested ??= archive(h, id, thread)
  })
  let proceed!: () => void
  const held = new Promise<void>((resolve) => { proceed = resolve })
  v.at.start = () => held
  v.pause()
  await v.b.stop()
  await until(() => requested, 'the archive request')
  await requested
  await until(() => since(v).includes('start'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  proceed()
  expect(since(v)).toEqual(['start'])
  await over(h, id)
  expect(since(v).filter((a) => a === 'start')).toHaveLength(1)
})

it('loses nothing done there at any moment around the packing and the stop', async () => {
  const does: Record<string, (v: Vm) => void> = {
    file: (v) => writeFileSync(join(v.there, 'late.txt'), 'late'),
    commit: (v) => { git(v.there, 'commit', '-q', '--allow-empty', '-m', 'late') },
    detached: (v) => { git(v.there, 'checkout', '-q', '--detach'); git(v.there, 'commit', '-q', '--allow-empty', '-m', 'late'); git(v.there, 'tag', 'late') },
  }
  for (const [what, make] of Object.entries(does)) for (const moment of ['pack', 'packed', 'stop', 'look'] as const) {
    const at = `${what} at ${moment}`
    const v = await vm()
    const { h, id, thread } = await begin(v)
    v.at[moment] = () => { delete v.at[moment]; make(v) }
    await sleep(h, id)
    // On its way as it's packed, it's in it; after that, it isn't what was packed.
    const packed = h.away.store.all<{ packed: string | null }>('SELECT packed FROM machines')[0]!.packed
    expect(packed !== null, at).toBe(moment === 'pack')
    await archive(h, id, thread)
    if (what === 'file') {
      await state(h, 'asking')
      expect(jobOf(h)!.items, at).toEqual(['late.txt'])
      await answer(h, 'commit')
    }
    if (what === 'detached') {
      // The stand-in's owner brings `fix` alone: a commit left out is never let go.
      await state(h, 'failed')
      expect(v.b.gone, at).toBe(false)
      git(repo, 'fetch', '-q', v.there, 'refs/tags/late:refs/tags/late')
      await answer(h, 'again')
    }
    await over(h, id, at)
    expect(git(repo, 'log', '--all', '--format=%s').split('\n'), at).toContain(what === 'file' ? 'the rest' : 'late')
    await clear(h, v)
  }
}, 60_000)

it('a message as it’s packed gives the sleep up at once, and is sent', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  let packing = false
  v.at.pack = () => { packing = true; return new Promise(() => {}) }
  const slept = h.away.sleep('vms', id).then(() => 'slept', (error: { kind: string }) => error.kind)
  await until(() => packing)
  const at = Date.now()
  await h.call(id, 'thread.send', { thread, text: 'One more thing', requestId: 'm1' })
  expect(await slept).toBe('busy')
  await until(async () => JSON.stringify(await h.call(id, 'thread.read', { thread }).catch(() => '')).includes('One more thing'), 'it to be there')
  expect(Date.now() - at).toBeLessThan(2_000)
  expect(v.up).toBe(true)
  expect(v.b.asked).not.toContain('stop')
  // It works there again, too.
  await until(async () => (await h.call<ThreadInfo[]>(id, 'thread.list')).every((t) => t.status.state === 'done'))
  delete v.at.pack
  await sleep(h, id)
  await archive(h, id, thread)
  await over(h, id)
  expect(JSON.stringify(h.away.copies.view('', h.away.copies.threads('')[0]!.id).entries)).toContain('One more thing')
})

it('home stopped as it packs or stops it, it sleeps without, and is woken; stopped as it’s put away, it goes on asleep', async () => {
  for (const step of ['pack', 'look', 'paused'] as const) {
    const v = await vm()
    let { h, id, thread } = await begin(v)
    let reached = false
    v.at[step] = () => { reached = true; return new Promise((_, fail) => { setTimeout(() => fail(new Error('home stopped')), 200) }) }
    void h.away.sleep('vms', id).catch(() => {})
    await until(() => reached, step)
    await h.close()
    v.at = {}
    h = await home(w, v.b.owner)
    // Either way, by how far it got: it's stopped as home is back, or stays up.
    await until(() => h.state(id) === 'connected' || h.entry(id)?.sleep?.pausing === undefined && h.state(id) === 'asleep', step)
    v.b.owner.pack = async () => undefined
    if (h.state(id) === 'connected') await sleep(h, id)
    expect(h.away.store.all('SELECT packed FROM machines'), step).toEqual([{ packed: null }])
    v.b.asked.length = 0
    await archive(h, id, thread)
    await over(h, id, step)
    expect(since(v), step).toContain('start')
    await clear(h, v)
  }
  for (const step of ['slept', 'archive', 'archived', 'delete'] as const) {
    const v = await vm()
    let { h, id, thread } = await begin(v)
    await sleep(h, id)
    v.b.asked.length = 0
    let reached = false
    v.at[step] = () => { reached = true; return new Promise((_, fail) => { setTimeout(() => fail(new Error('home stopped')), 200) }) }
    await archive(h, id, thread)
    await until(() => reached, step)
    await h.close()
    v.at = {}
    h = await home(w, v.b.owner)
    h.away.local.resume()
    await over(h, id, step)
    expect(since(v), step).not.toContain('start')
    expect(git(repo, 'log', '-1', '--format=%s', 'fix')).toBe('the fix')
    expect(h.away.copies.threads('')).toHaveLength(1)
    await clear(h, v)
  }
}, 60_000)

it('kept by the user as they’re asked, it sleeps on, and is put away later all the same; asked twice, it’s one archive', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  writeFileSync(join(v.there, 'a.mjs'), 'x')
  await sleep(h, id)
  await archive(h, id, thread)
  await state(h, 'asking')
  await answer(h, 'cancel')
  await until(() => !jobOf(h))
  expect(h.state(id)).toBe('asleep')
  await Promise.all([archive(h, id, thread), archive(h, id, thread)])
  await state(h, 'asking')
  expect(h.away.store.all('SELECT id FROM jobs')).toHaveLength(1)
  await answer(h, 'delete')
  await over(h, id)
  expect(v.b.asked).not.toContain('start')
  expect(v.b.asked.filter((a) => a === 'delete')).toHaveLength(1)
})

it('says a message wasn’t sent without waking it, and gives it back', async () => {
  const v = await vm()
  const { h, id, thread } = await begin(v)
  await sleep(h, id)
  h.away.store.run('INSERT INTO held (machine, thread, id, at, params, failed) VALUES (?, ?, ?, ?, ?, ?)', id, thread, 'm1', 1, JSON.stringify({ text: 'And the shop' }), 'Refused')
  await archive(h, id, thread)
  await state(h, 'failed')
  expect(jobOf(h)!.title).toBe("Not archived: A message wasn't sent")
  await answer(h, 'back')
  await over(h, id)
  expect(v.b.asked).not.toContain('start')
  expect(h.away.machines.held({ machine: 'local', thread: h.away.copies.threads('')[0]!.id })).toMatchObject([{ id: 'm1' }])
})

it('deletes a kept one the same way; one kept since it went to sleep was packed as its thread’s, so it’s woken', async () => {
  const v = await vm()
  const { h, id } = await begin(v, { kept: true })
  await sleep(h, id)
  await h.away.machines.remove(id, null)
  await over(h, id)
  expect(since(v)).toEqual(['pack', 'stop packed', 'slept', 'archive packed', 'slept', 'delete'])
  await clear(h, v)

  const other = await vm()
  const second = await begin(other)
  await sleep(second.h, second.id)
  await second.h.away.machines.keep(second.id, 'Farm')
  await second.h.away.machines.remove(second.id, null)
  await over(second.h, second.id)
  expect(since(other)).toContain('start')
})
