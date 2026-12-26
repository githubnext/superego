// Held notes: what lane_send keeps while it can't go (here, the lead paused on a usage limit), and the delivery that
// follows (claimed, sent, acknowledged or left unconfirmed), never replayed. Real profile store and lane transcripts,
// with faults confined to the lead's transport and store boundaries.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { DaemonExtension } from 'superego'
import { callTool, say } from 'superego/testing'
import type { State } from '../lead.ts'
import { BOARD, PANE, type Board } from '../shared.ts'
import { LEAD_MODULE, leadTest, linkedProject, profile, ticks } from './harness.ts'

const t = leadTest()
function fault(mode: string) {
  return { ...profile({}), 'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const extension = lead({ tickMs: 100 })
export default { ...extension, setup(api) {
  const store = api.state(), mode = '${mode}'
  let attempts = 0, release, paused = false, swapped = false, held = false
  const gate = new Promise(resolve => { release = resolve })
  api.method('lead.startTestLane', ({ id }) => api.threads.start({ parent: id, title: 'Build', prompt: 'Build', profile: mode === 'excluded' ? 'no-reports' : undefined }))
  api.method('lead.release', () => { release(); return null })
  api.method('lead.notes', async ({ id }) => ({ state: await store.get(id), attempts, paused }))
  api.method('lead.pause', ({ id, paused }) => store.update(id, s => {
    const { paused: _, ...rest } = s ?? {}
    return paused ? { ...rest, paused: { kind: 'quota', agent: 'pi', agentTitle: 'Pi', reason: 'Usage limit', at: Date.now(), source: { thread: id, title: 'Lead', role: 'lead' } } } : rest
  }).then(() => null))
  api.method('lead.legacy', ({ id }) => store.update(id, s => ({ ...s, held: { '999': { text: 'Legacy note', at: 1, count: 1 } } })).then(() => null))
  async function send(dispatch) {
    attempts++
    if (mode === 'reject') throw Error('rejected')
    if (mode === 'overlap' || mode === 'takeover') await gate
    const receipt = await dispatch()
    if (mode === 'transfer') { paused = true; await gate }
    if (mode === 'disconnect') { paused = true; await gate; throw Error('disconnected') }
    if (mode === 'lost' || mode === 'overlap' && attempts === 1) throw Error('reply lost')
    return receipt
  }
  return extension.setup({ ...api,
    async call(method, params) {
      if (mode === 'omitted' && method === 'thread-reports.claim') return { taken: [], owned: [] }
      return api.call(method, params)
    },
    threads: { ...api.threads, async get(id) {
      if (mode === 'archiveLocal' && held && !paused && id === '10') { paused = true; await gate }
      return api.threads.get(id)
    }, async send(...args) {
      if (mode === 'relay' && !args[2]?.from) throw Error('relay refused')
      return send(() => api.threads.send(...args))
    } },
    machines: { ...api.machines, async call(link, method, params) {
      if (method === 'thread.read' && held && !paused && (mode === 'append' || mode === 'replaceFree' || mode === 'preflight')) {
        paused = true
        await gate
        if (mode === 'preflight') throw Error('offline before dispatch')
      }
      if (method === 'thread.send') return send(() => api.machines.call(link, method, params))
      if (mode === 'archive' && method === 'thread.archive') throw Error('archive refused')
      if (mode === 'omitted' && method === 'thread-reports.claim') return { taken: [], owned: [] }
      if (mode === 'archive' && method === 'thread-reports.claim') return { taken: [] } // older receiver
      if (mode === 'unknown' && method === 'thread-reports.claim') throw Object.assign(Error('offline'), { kind: 'disconnected' })
      return api.machines.call(link, method, params)
    } },
    state: () => ({ ...store, async update(id, edit) {
      // Abort a proposed claim and commit a replacement before re-entering the same store edit.
      let lane, claimed
      try {
        await store.update(id, s => {
          const next = edit(s)
          if (Object.keys(next?.held ?? {}).length) held = true
          if (mode === 'claim' && !Object.keys(s?.sending ?? {}).length && Object.keys(next?.sending ?? {}).length) claimed = true
          if (mode === 'ack' && Object.keys(s?.sending ?? {}).length && !Object.keys(next.sending ?? {}).length) throw Error('receipt save failed')
          if (mode === 'replace' && !swapped) {
            lane = Object.keys(s?.held ?? {}).find(k => next.sending?.[k])
            if (lane) throw Error('replace now')
          }
          return next
        })
        if (claimed) throw Error('interrupted after durable claim, before dispatch')
      } catch (error) {
        if (!lane) throw error
        swapped = true
        await store.update(id, s => ({ ...s, held: { [lane]: { revision: 'beta', text: 'NoteBeta', count: 1, at: Date.now() } } }))
        await store.update(id, edit)
        paused = true
        await gate
      }
    } }),
  })
} }` }
}

async function started(remote: boolean, mode: string) {
  const work = t.hold('work')
  let resume!: () => void, entered = false
  const gate = new Promise<void>(resolve => { resume = resolve })
  const pause: DaemonExtension = { name: 'pause', setup(api) {
    api.beforeSend(async ({ by, text }) => {
      if (by === 'lead' && text.includes('NoteAlpha')) { entered = true; await gate }
    })
  } }
  const lane = [callTool('bash', { command: work.command }), say('Finished'), say('Received'), say('Next')]
  const thread = remote ? '2' : '10'
  const { mac, box } = await t.upWithBox({}, [
    ...remote ? [callTool('lane_start', { machine: 'box', title: 'Build', prompt: 'Build', ...mode === 'excluded' ? { profile: 'no-reports' } : {} }), say('Started')] : lane.slice(0, 1),
    callTool('lane_send', { thread, text: 'NoteAlpha' }), say('Held'),
    ...remote ? [] : [say('Finished'), ...mode === 'excluded' ? [say('Received')] : []],
    ...mode === 'overlap' ? [callTool('lane_send', { thread, text: 'NoteBeta' }),
      callTool('lane_send', { thread, text: 'NoteGamma' }), say('Queued')] : [],
    ...mode === 'append' ? [callTool('lane_send', { thread, text: 'NoteBeta' }), say('Sent')] : [],
    ...mode === 'archive' ? [callTool('lane_archive', { thread }), say('Refused')] : [],
    say('Noted'), say('Next'), say('Done'),
  ], remote ? lane : [], !remote && mode === 'transform' ? [pause] : [],
  fault(mode), remote && mode === 'transform' ? [pause] : [])
  if (mode === 'excluded') {
    const dir = join((remote ? box : mac).dataDir, 'profiles', 'no-reports')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'profile.ts'), "export default { without: ['thread-reports'] }")
  }
  const lead = remote ? await mac.thread('Start', { cwd: (await linkedProject(t)).here }) : await mac.thread(undefined, { title: 'Lead' })
  const id = lead.id
  const target = remote ? box : mac
  if (!remote) await mac.call('lead.startTestLane', { id })
  await target.waitFor(thread, async () => (await target.toolCalls(thread)).length > 0, 'working')
  const read = () => mac.call<{ state: State; attempts: number; paused: boolean }>('lead.notes', { id })
  const board = await mac.watch<Board>(BOARD, { scope: id })
  // Paused, the note is held; else, the lane at work, it would steer it at once.
  await mac.call('lead.pause', { id, paused: true })
  await mac.send(id, 'Follow up')
  const [key, original] = Object.entries((await read()).state.held!)[0]!
  expect(original.text).toBe('NoteAlpha')
  // Kept held (`away`, `handoff`); tried while the lane still works (ownership unconfirmed); or sent once it's free.
  if (['unknown', 'excluded'].includes(mode)) await mac.call('lead.pause', { id, paused: false })
  else if (!['away', 'handoff'].includes(mode)) {
    work.release()
    await target.idle(thread)
    await mac.call('lead.pause', { id, paused: false })
  }
  return { mac, box, target, thread, lead, id, read, board, key, original, work, entered: () => entered, resume }
}

it('keeps a held note available to drop across a real disconnect', async () => {
  const { mac, box, board, read, key, original, id } = await started(true, 'away')
  await box.restart({ model: [say('Finished'), say('Received')], whileStopped: async () => {
    await board.until(b => Boolean(b.unavailable?.includes(key)), 'disconnected')
    expect(board.value.held[key]).toEqual(original)
    expect((await read()).attempts).toBe(0)
    await mac.dispatch('lead.dropNote', { id, lane: key, revision: original.revision })
  } })
  await ticks(3)
  expect((await read()).attempts).toBe(0)
}, 25_000)

it.each(['append', 'preflight'])('linked preflight: %s', async mode => {
  const { mac, box, read, thread, id } = await started(true, mode)
  await mac.until(async () => (await read()).paused, 'before claim')
  if (mode !== 'preflight') await mac.send(id, 'Write while free')
  await mac.call('lead.release', {})
  const expected = mode === 'preflight' ? 'NoteAlpha' : 'NoteBeta'
  await box.waitFor(thread, async () => (await box.transcript(thread)).includes(expected), 'received')
  await ticks(3)
  expect((await read()).attempts).toBe(1)
  expect(await box.transcript(thread)).toContain('NoteAlpha')
}, 25_000)

it('keeps the lane and note on archive failure, and the note after external archive', async () => {
  const { mac, box, board, read, key, original, thread, id } = await started(true, 'archive')
  await box.idle(thread)
  await mac.send(id, 'Archive')
  await mac.waitFor(id, async () => (await mac.transcript(id)).includes('archive refused'), 'archive failed')
  const after = await read()
  expect(after.state.remote?.[key]).toBeDefined()
  expect(after.state.held?.[key]).toEqual(original)
  expect(after.attempts).toBe(0)
  await board.until(b => Boolean(b.problems[key]?.includes('Update Superego')), 'old receiver cannot guard admission')
  await box.dispatch('thread.archive', { thread })
  await board.until(b => Boolean(b.unavailable?.includes(key)), 'orphaned')
  expect(board.value.held[key]).toEqual(original)
}, 25_000)

it('local: handoff before acceptance rejects the former lead after user takeover', async () => {
  const { mac, thread, id, key, entered, resume, read } = await started(false, 'transform')
  let next: string
  try {
    await mac.until(entered, 'claimed and paused before admission')
    expect((await read()).state.sending?.[key]?.text).toBe('NoteAlpha')
    next = (await mac.call<{ thread: string }>('thread.handoff', { thread: id })).thread
    expect((await mac.info(thread)).parent).toBe(next)
    await mac.send(thread, 'Mine now')
  } finally { resume() }
  const board = await mac.watch<Board>(BOARD, { scope: next })
  await mac.until(async () => Boolean(board.value.unconfirmed?.[key]) || (await mac.transcript(thread)).includes('NoteAlpha'), 'admission settled')
  expect(await mac.transcript(thread)).not.toContain('NoteAlpha')
  expect(board.value.unconfirmed?.[key]?.text).toBe('NoteAlpha')
  expect((await read()).attempts).toBe(1)
}, 25_000)

for (const remote of [false, true]) {
  const where = remote ? 'linked' : 'local'
  it(`${where}: a lookup omitted from both ownership lists grants no permission`, async () => {
    const { read, key, original, board, target, thread } = await started(remote, 'omitted')
    await target.idle(thread)
    await board.until(b => Boolean(b.problems[key]), 'ownership unknown')
    const saved = await read()
    expect(saved.state.held?.[key]).toEqual(original)
    expect(saved.attempts).toBe(0)
    expect(saved.state.reported?.[key]).toBeUndefined()
    expect(saved.state.remote?.[key]?.reported).toBeUndefined()
  }, 25_000)

  it(`${where}: no permission to deliver or relay from a profile without Thread reports`, async () => {
    const { mac, target, thread, id, work, read, key, original, board } = await started(remote, 'excluded')
    expect((await target.info(thread)).without).toContain('thread-reports')
    await target.call('thread.send', { thread, text: 'Mine now' })
    work.release()
    await target.waitFor(thread, async () => (await target.transcript(thread)).includes('Received'), 'private answer')
    await board.until(b => Boolean(b.problems[key]), 'ownership unknown')
    await ticks(3)
    const saved = await read()
    expect(saved.state.held?.[key]).toEqual(original)
    expect(saved.attempts).toBe(0)
    expect(saved.state.reported?.[key]).toBeUndefined()
    expect(saved.state.remote?.[key]?.reported).toBeUndefined()
    expect(await mac.transcript(id)).not.toContain('Received')
  }, 25_000)

  it(`${where}: a receipt follows a claim transferred by handoff without replay`, async () => {
    const { mac, target, thread, id, read, key } = await started(remote, 'transfer')
    await mac.until(async () => (await read()).paused, 'after acceptance')
    await target.idle(thread)
    const { thread: next } = await mac.call<{ thread: string }>('thread.handoff', { thread: id })
    const moved = async () => (await mac.call<{ state: State }>('lead.notes', { id: next })).state
    expect((await moved()).sending?.[key]?.text).toBe('NoteAlpha')
    await mac.call('lead.release', {})
    await mac.until(async () => !(await moved()).sending?.[key], 'receipt applied on continuing lead')
    await ticks(3)
    expect((await read()).attempts).toBe(1)
    expect((await target.transcript(thread)).split('NoteAlpha')).toHaveLength(2)
  }, 25_000)

  it(`${where}: user admission overtakes a paused transform after the ownership check`, async () => {
    const { mac, target, thread, board, key, entered, resume } = await started(remote, 'transform')
    try {
      await mac.until(entered, 'in later transform')
      await target.send(thread, 'Mine now')
    } finally { resume() }
    await board.until(b => Boolean(b.unconfirmed?.[key]), 'overtaken send refused')
    const transcript = await target.transcript(thread)
    expect(transcript).toContain('Mine now')
    expect(transcript).not.toContain('NoteAlpha')
  }, 25_000)

  it(`${where}: a stale edit cannot claim a replacement`, async () => {
    const { mac, read, key, target, thread } = await started(remote, 'replace')
    await mac.until(async () => (await read()).paused, 'stale claim returned')
    expect((await read()).state.sending?.[key]).toBeUndefined()
    expect((await read()).state.held?.[key]?.text).toBe('NoteBeta')
    await mac.call('lead.release', {})
    await target.waitFor(thread, async () => (await target.transcript(thread)).includes('NoteBeta'), 'replacement received')
    expect(await target.transcript(thread)).not.toContain('NoteAlpha')
  }, 25_000)

  it(`${where}: block a successor until explicit resolution, rejecting active and stale drops`, async () => {
    const { mac, read, key, target, thread, board, id, original } = await started(remote, 'overlap')
    await mac.until(async () => (await read()).attempts === 1, 'in flight')
    const claim = (await read()).state.sending![key]!
    const resolve = () => mac.dispatch('lead.dropNote', { id, lane: key, revision: claim.revision, unconfirmed: true })
    await expect(resolve()).rejects.toThrow('note changed')
    await mac.send(id, 'Two more')
    expect((await read()).state.held?.[key]?.count).toBe(2)
    await expect(mac.dispatch('lead.dropNote', { id, lane: key, revision: original.revision })).rejects.toThrow('note changed')
    await mac.call('lead.release', {})
    await board.until(b => Boolean(b.unconfirmed?.[key]), 'visible uncertainty')
    await ticks(3)
    expect((await read()).attempts).toBe(1)
    await resolve()
    await target.waitFor(thread, async () => (await target.transcript(thread)).includes('NoteGamma'), 'successor delivered')
    const transcript = await target.transcript(thread)
    for (const note of ['NoteAlpha', 'NoteBeta', 'NoteGamma']) expect(transcript.split(note)).toHaveLength(2)
    expect((await read()).attempts).toBe(2)
  }, 25_000)

  it.each(['reject', 'lost', 'ack', 'takeover', 'claim'])(`${where}: preserve uncertainty across restart after %s`, async mode => {
    const { mac, read, key, target, thread, board, id, lead } = await started(remote, mode)
    if (mode === 'takeover') {
      await mac.until(async () => (await read()).attempts === 1, 'past preflight')
      await target.send(thread, 'Mine now')
      await mac.call('lead.release', {})
    }
    await board.until(b => Boolean(b.unconfirmed?.[key]), 'visible uncertainty')
    const claim = board.value.unconfirmed![key]!
    expect(claim.text).toBe('NoteAlpha')
    const copies = mode === 'lost' || mode === 'ack' ? 1 : 0
    expect((await read()).attempts).toBe(mode === 'claim' ? 0 : 1)
    expect((await target.transcript(thread)).split('NoteAlpha')).toHaveLength(copies + 1)
    await mac.restart({ model: 'echo' })
    const restored = await mac.watch<Board>(BOARD, { scope: id })
    await restored.until(b => Boolean(b.unconfirmed?.[key]), 'unconfirmed after restart')
    await ticks(3)
    expect(restored.value.unconfirmed![key]).toEqual(claim)
    expect((await read()).attempts).toBe(0)
    expect((await target.transcript(thread)).split('NoteAlpha')).toHaveLength(copies + 1)
    if (!remote && mode === 'lost') {
      await mac.call('lead.legacy', { id })
      await restored.until(b => Boolean(b.held['999']?.revision), 'legacy orphan')
      const pane = await (await t.showBoard(lead)).render({ pane: { kind: PANE }, thread: id })
      await t.window!.until(() => pane.text().includes('Legacy note') && pane.text().includes('NoteAlpha'), 'both recoverable')
      await pane.click('.lead-board__recovery + .lead-board__recovery button')
      await restored.until(b => !b.held['999'], 'orphan dropped')
      expect(restored.value.unconfirmed![key]).toEqual(claim)
      await pane.click('.lead-board__recovery button:last-child')
      await restored.until(b => !b.unconfirmed?.[key], 'resolved')
      expect((await read()).attempts).toBe(0)
    }
  }, 25_000)
}

it('keeps the note across local archive and delivers once on unarchive', async () => {
  const { mac, thread, read, key, original } = await started(false, 'archiveLocal')
  await mac.until(async () => (await read()).paused, 'before checking availability')
  await mac.dispatch('thread.archive', { thread })
  await mac.call('lead.release', {})
  await ticks(3)
  expect((await read()).state.held?.[key]).toEqual(original)
  expect((await read()).attempts).toBe(0)
  await mac.dispatch('thread.unarchive', { thread })
  await mac.waitFor(thread, async () => (await mac.transcript(thread)).includes('NoteAlpha'), 'delivered after unarchive')
  expect((await read()).attempts).toBe(1)
}, 25_000)

it('does not publish a user answer or advance reported while ownership is unknown', async () => {
  const { mac, box, id, read, board, thread, key, work } = await started(true, 'unknown')
  const before = (await read()).state.remote![key]!.reported
  await box.call('thread.send', { thread, text: 'Mine now' })
  work.release()
  await box.waitFor(thread, async () => (await box.transcript(thread)).includes('Received'), 'user reply')
  await board.until(b => Boolean(b.problems[key]?.includes('ownership')), 'ownership unknown')
  await ticks(4)
  expect((await read()).attempts).toBe(0)
  expect((await read()).state.remote![key]!.reported).toBe(before)
  expect(await mac.transcript(id)).not.toContain('Received')
}, 25_000)

it('delivers a held linked note after handoff to the continuing lead', async () => {
  const { mac, box, id, thread, work, key } = await started(true, 'handoff')
  const { thread: next } = await mac.call<{ thread: string }>('thread.handoff', { thread: id })
  const board = await mac.watch<Board>(BOARD, { scope: next })
  await board.until(b => Boolean(b.held[key]), 'held note transferred')
  await mac.call('lead.pause', { id: next, paused: false })
  work.release()
  await box.waitFor(thread, async () => (await box.transcript(thread)).includes('NoteAlpha'), 'continuation delivered')
  expect((await box.transcript(thread)).split('NoteAlpha')).toHaveLength(2)
  expect(await box.transcript(thread)).toContain(`thread ${next} on`)
}, 25_000)

it('does not replay after receiver acceptance, disconnect and lost acknowledgement', async () => {
  const { mac, box, thread, board, key, read } = await started(true, 'disconnect')
  await mac.until(async () => (await read()).paused, 'accepted but no receipt')
  await box.idle(thread)
  expect(await box.transcript(thread)).toContain('NoteAlpha')
  await box.restart({ model: 'echo', whileStopped: async () => {
    await mac.call('lead.release', {})
    await board.until(b => Boolean(b.unconfirmed?.[key]), 'uncertain while disconnected')
  } })
  await ticks(4)
  expect((await read()).attempts).toBe(1)
  expect((await box.transcript(thread)).split('NoteAlpha')).toHaveLength(2)
}, 25_000)

it.each([true, false])('accepts the Proof reply once even if the lead relay fails (busy: %s)', async busy => {
  const work = t.hold('proof')
  const { mac } = await t.upWithBox({}, [callTool('bash', { command: work.command }), say('Finished'), say('Received')], [], [], fault('relay'))
  const { id } = await mac.thread(undefined, { title: 'Lead' })
  const lane = '10'
  await mac.call('lead.startTestLane', { id })
  await mac.waitFor(lane, async () => (await mac.toolCalls(lane)).length > 0, 'working')
  if (!busy) { work.release(); await mac.idle(lane) }
  await mac.dispatch('lead.sendBack', { id, lane, flag: 'proof', text: 'Add tests first' })
  expect(await mac.transcript(id)).toContain('relay refused')
  if (busy) {
    // At work, it steers the lane: nothing held.
    const { state } = await mac.call<{ state: State }>('lead.notes', { id })
    expect(state.held?.[lane]).toBeUndefined()
    work.release()
  }
  await mac.waitFor(lane, async () => (await mac.transcript(lane)).includes('Add tests first'), 'reply delivered')
  expect((await mac.transcript(lane)).split('Add tests first')).toHaveLength(2)
}, 25_000)
