// Real profile store and lane transcripts, with faults confined to the lead's transport and store boundaries.
import { expect, it } from 'vitest'
import threadReports from '@superegotools/thread-reports/daemon'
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
  api.method('lead.startTestLane', ({ id }) => api.threads.start({ parent: id, title: 'Build', prompt: 'Build' }))
  api.method('lead.release', () => { release(); return null })
  api.method('lead.notes', async ({ id }) => ({ state: await store.get(id), attempts, paused }))
  api.method('lead.legacy', ({ id }) => store.update(id, s => ({ ...s, held: { '999': { text: 'Legacy note', at: 1, count: 1 } } })).then(() => null))
  async function send(dispatch) {
    attempts++
    if (mode === 'reject') throw Error('rejected')
    if (mode === 'overlap' || mode === 'takeover') await gate
    const receipt = await dispatch()
    if (mode === 'lost' || mode === 'overlap' && attempts === 1) throw Error('reply lost')
    return receipt
  }
  return extension.setup({ ...api,
    threads: { ...api.threads, send: (...args) => send(() => api.threads.send(...args)) },
    machines: { ...api.machines, async call(link, method, params) {
      if (method === 'thread.read' && held && !paused && (mode === 'append' || mode === 'replaceFree' || mode === 'preflight')) {
        paused = true
        await gate
        if (mode === 'preflight') throw Error('offline before dispatch')
      }
      if (method === 'thread.send') return send(() => api.machines.call(link, method, params))
      if (mode === 'archive' && method === 'thread.archive') throw Error('archive refused')
      if (mode === 'archive' && method === 'thread-reports.claim') throw Object.assign(Error('offline'), { kind: 'disconnected' })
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
  const lane = [callTool('bash', { command: work.command }), say('Finished'), say('Received'), say('Next')]
  const thread = remote ? '2' : '10'
  const { mac, box } = await t.upWithBox({}, [
    ...remote ? [callTool('lane_start', { machine: 'box', title: 'Build', prompt: 'Build' }), say('Started')] : lane.slice(0, 1),
    callTool('lane_send', { thread, text: 'NoteAlpha' }), say('Held'),
    ...remote ? [] : [say('Finished')],
    ...mode === 'overlap' ? [callTool('lane_send', { thread, text: 'NoteBeta' }),
      callTool('lane_send', { thread, text: 'NoteGamma' }), say('Queued')] : [],
    ...mode === 'append' || mode === 'replaceFree' ? [callTool('lane_send', { thread, text: 'NoteBeta', replace: mode === 'replaceFree' }), say('Sent')] : [],
    ...mode === 'archive' ? [callTool('lane_archive', { thread }), say('Refused')] : [],
    say('Noted'), say('Next'), say('Done'),
  ], remote ? lane : [], !remote && mode === 'takeover' ? [threadReports] : [], fault(mode))
  const lead = remote ? await mac.thread('Start', { cwd: (await linkedProject(t)).here }) : await mac.thread(undefined, { title: 'Lead' })
  const id = lead.id
  const target = remote ? box : mac
  if (!remote) await mac.call('lead.startTestLane', { id })
  await target.until(async () => (await target.toolCalls(thread)).length > 0, 'working')
  const read = () => mac.call<{ state: State; attempts: number; paused: boolean }>('lead.notes', { id })
  const board = await mac.watch<Board>(BOARD, { scope: id })
  await mac.send(id, 'Follow up')
  const [key, original] = Object.entries((await read()).state.held!)[0]!
  expect(original.text).toBe('NoteAlpha')
  if (mode !== 'away') work.release()
  return { mac, box, target, thread, lead, id, read, board, key, original }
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

it.each(['append', 'replaceFree', 'preflight'])('linked preflight: %s', async mode => {
  const { mac, box, read, thread, id } = await started(true, mode)
  await mac.until(async () => (await read()).paused, 'before claim')
  if (mode !== 'preflight') await mac.send(id, 'Write while free')
  await mac.call('lead.release', {})
  const expected = mode === 'preflight' ? 'NoteAlpha' : 'NoteBeta'
  await box.until(async () => (await box.transcript(thread)).includes(expected), 'received')
  await ticks(3)
  expect((await read()).attempts).toBe(1)
  expect((await box.transcript(thread)).includes('NoteAlpha')).toBe(mode !== 'replaceFree')
}, 25_000)

it('keeps the lane and note on archive failure, and the note after external archive', async () => {
  const { mac, box, board, read, key, original, thread, id } = await started(true, 'archive')
  await box.idle(thread)
  await mac.until(async () => (await mac.transcript(id)).includes('archive refused'), 'archive failed')
  const after = await read()
  expect(after.state.remote?.[key]).toBeDefined()
  expect(after.state.held?.[key]).toEqual(original)
  expect(after.attempts).toBe(0)
  await box.dispatch('thread.archive', { thread })
  await board.until(b => Boolean(b.unavailable?.includes(key)), 'orphaned')
  expect(board.value.held[key]).toEqual(original)
}, 25_000)

for (const remote of [false, true]) {
  const where = remote ? 'linked' : 'local'
  it(`${where}: a stale edit cannot claim a replacement`, async () => {
    const { mac, read, key, target, thread } = await started(remote, 'replace')
    await mac.until(async () => (await read()).paused, 'stale claim returned')
    expect((await read()).state.sending?.[key]).toBeUndefined()
    expect((await read()).state.held?.[key]?.text).toBe('NoteBeta')
    await mac.call('lead.release', {})
    await target.until(async () => (await target.transcript(thread)).includes('NoteBeta'), 'replacement received')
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
    await target.until(async () => (await target.transcript(thread)).includes('NoteGamma'), 'successor delivered')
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
