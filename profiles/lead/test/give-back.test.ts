import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { DaemonApi, DaemonExtension, ThreadInfo } from 'superego'
import { callTool, say, testDaemon } from 'superego/testing'
import { BOARD, PANE, type Board } from '../shared.ts'
import { bundled, daemonId, editable, LEAD_MODULE, leadTest, linkedProject, profile, ticks } from './harness.ts'

const t = leadTest()
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))
const row = (text: string) => [...document.querySelectorAll<HTMLElement>('.lead-board__row')].find((r) => r.textContent?.includes(text))

async function openBoard(lead: ThreadInfo) {
  await t.showBoard(lead, { window: true })
  await t.window!.dispatch('pane.open', { thread: lead.id, kind: PANE })
}

it('gives a taken local lane back from the board, restores ownership and reporting, and unblocks lane_read and sendBack', async () => {
  const laneId = '10'
  await t.up({ tickMs: 100 }, [
    say('Initial fix'),
    say('Simplified and proved'),
    callTool('lane_read', { thread: laneId }), say('Read blocked'),
    callTool('lane_read', { thread: laneId }), say('Read ok'),
    say('Send back done'),
    say('Final'),
  ])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const watched = await t.daemon!.watch<Board>(BOARD, { scope: lead.id })
  const lane = await t.parent.start({ parent: lead.id, title: 'Fix columns', prompt: 'Initial fix', noProfile: true })
  expect(lane.id).toBe(laneId)
  await t.daemon!.idle(lane.id)
  await watched.until((b) => b.reports.some((r) => r.id === lane.id && r.answer.includes('Initial fix')), 'initial report')
  expect(watched.value.taken).toBeUndefined()

  await t.daemon!.send(lane.id, 'Simplify and prove it')
  await t.daemon!.idle(lane.id)
  await watched.until((b) => Boolean(b.taken?.includes(lane.id)), 'taken on board', 10_000)
  expect(watched.value.problems[lane.id]).toBeUndefined()
  expect(watched.value.reports.find((r) => r.id === lane.id)?.answer).toContain('Initial fix')
  expect(await t.daemon!.call('thread-reports.claim', { threads: [lane.id] })).toEqual({ taken: [lane.id], owned: [] })

  await t.daemon!.send(lead.id, 'Read the lane')
  await t.daemon!.idle(lead.id)
  const blockedRead = (await t.daemon!.toolCalls(lead.id)).find((c) => c.name === 'lane_read')
  expect(blockedRead?.result?.isError).toBe(true)
  expect(blockedRead?.result?.text).toContain('Lane ownership unconfirmed.')

  await openBoard(lead)
  await t.window!.until(() => Boolean(row('Fix columns')?.querySelector('.lead-board__giveback')), 'Give back drawn', 10_000)
  const takenRow = row('Fix columns')!
  const takenBar = takenRow.querySelector<HTMLElement>('.lead-board__taken')!
  const button = takenRow.querySelector<HTMLButtonElement>('.lead-board__giveback')!
  expect(takenBar.textContent).toContain('You took over this lane')
  expect(button.textContent).toBe('Give back to lead')
  for (const el of [takenRow, takenBar, button]) expect(el.classList.contains('superego-selectable')).toBe(false)

  button.click()
  await watched.until((b) => !b.taken?.includes(lane.id), 'taken cleared', 10_000)
  await t.window!.until(() => !row('Fix columns')?.querySelector('.lead-board__taken'), 'taken bar cleared', 10_000)
  await watched.until((b) => b.reports.some((r) => r.id === lane.id && r.answer.includes('Simplified and proved')), 'latest report recorded', 10_000)
  expect(await t.daemon!.call('thread-reports.claim', { threads: [lane.id] })).toEqual({ taken: [], owned: [lane.id] })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, `On the board, the user gave [Fix columns](thread:${lane.id}) back to you: it's yours again. Use lane_read with thread "${lane.id}" to read its latest answer.`)) > 0, 'lead told')
  await t.daemon!.idle(lead.id)
  const reads = (await t.daemon!.toolCalls(lead.id)).filter((c) => c.name === 'lane_read')
  expect(reads).toHaveLength(2)
  expect(reads[1]?.result?.isError).not.toBe(true)
  expect(reads[1]?.result?.text).toContain('Simplified and proved')

  await t.daemon!.dispatch('lead.sendBack', { id: lead.id, lane: lane.id, flag: 'proof', text: 'One more check' })
  await t.daemon!.waitFor(lane.id, async () => (await said(lane.id, 'One more check')) > 0, 'send back delivered')
  await watched.stop()
}, 30_000)

it('refuses unauthorized callers, unconfirmed children, invalid lanes, and missing thread-reports', async () => {
  let api!: DaemonApi
  const meddler: DaemonExtension = { name: 'meddler', setup(superego) { api = superego } }
  await t.up({ tickMs: 100 }, [say('Start'), say('User turn')], [meddler])
  const lead = await t.daemon!.thread(undefined, { title: 'Lead' })
  const lane = await t.parent.start({ parent: lead.id, title: 'Owned lane', prompt: 'Start', noProfile: true })
  const other = await t.daemon!.thread(undefined, { title: 'Other lead' })
  await t.daemon!.idle(lane.id)

  await expect(api.dispatch('lead.giveBack', { id: lead.id, lane: lane.id })).rejects.toMatchObject({ kind: 'forbidden' })
  await expect(t.daemon!.call('relay.as', {
    caller: { from: lead.id }, method: 'action.run', params: { id: 'lead.giveBack', params: { id: lead.id, lane: lane.id } },
  })).rejects.toMatchObject({ kind: 'forbidden' })
  for (const params of [{ id: lane.id, lane: lane.id }, { id: other.id, lane: lane.id }, { id: lead.id, lane: other.id }]) {
    await expect(t.daemon!.dispatch('lead.giveBack', params)).rejects.toMatchObject({ kind: 'not_found' })
  }
  await expect(t.daemon!.dispatch('lead.giveBack', { id: lead.id, lane: lane.id })).rejects.toMatchObject({
    kind: 'invalid', message: expect.stringContaining('already belongs to the lead'),
  })

  const unconfirmed = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Unconfirmed', noProfile: true })
  await expect(t.daemon!.dispatch('lead.giveBack', { id: lead.id, lane: unconfirmed.id })).rejects.toMatchObject({
    kind: 'invalid', message: expect.stringContaining("can't be given back"),
  })
  expect(await t.daemon!.call('thread-reports.claim', { threads: [unconfirmed.id] })).toEqual({ taken: [], owned: [] })

  await t.daemon!.send(lane.id, 'User message')
  await t.daemon!.idle(lane.id)
  await expect(api.dispatch('thread-reports.giveBack', { thread: lane.id, parent: lead.id })).rejects.toMatchObject({ kind: 'forbidden' })
  await expect(api.call('thread-reports.giveBack', { thread: lane.id, parent: lead.id })).rejects.toThrow('No method thread-reports.giveBack')
  for (const caller of [{ from: lead.id }, { from: lead.id, extension: 'lead' }]) {
    await expect(t.daemon!.call('relay.as', { caller, method: 'thread-reports.giveBack', params: { thread: lane.id, parent: lead.id } }))
      .rejects.toMatchObject({ kind: 'forbidden' })
  }

  await t.daemon!.dispatch('thread.archive', { thread: lane.id })
  await expect(t.daemon!.dispatch('lead.giveBack', { id: lead.id, lane: lane.id })).rejects.toMatchObject({
    kind: 'invalid', message: expect.stringContaining('archived'),
  })

  const noReportsDir = join(t.daemon!.dataDir, 'profiles', 'no-reports')
  mkdirSync(noReportsDir, { recursive: true })
  writeFileSync(join(noReportsDir, 'profile.ts'), "export default { without: ['thread-reports'] }")
  const excluded = await t.daemon!.call<ThreadInfo>('thread.start', { parent: lead.id, title: 'Excluded', profile: 'no-reports' })
  await expect(t.daemon!.dispatch('lead.giveBack', { id: lead.id, lane: excluded.id })).rejects.toMatchObject({
    kind: 'invalid', message: expect.stringContaining("can't be given back"),
  })

  const bare = await testDaemon({ profileName: 'lead', profile: profile({ tickMs: 100 }), model: 'echo', extensions: [...bundled] })
  try {
    const bareLead = await bare.thread(undefined, { title: 'Bare lead' })
    const bareLane = await bare.call<ThreadInfo>('thread.start', { parent: bareLead.id, title: 'Bare lane', noProfile: true })
    await expect(bare.dispatch('lead.giveBack', { id: bareLead.id, lane: bareLane.id })).rejects.toMatchObject({
      kind: 'unavailable', message: expect.stringContaining("Thread reports isn't running"),
    })
  } finally { await bare.close() }
}, 40_000)

it('refuses a saved remote lane whose actual parent is on another machine or outside this lead’s lineage', async () => {
  const { mac, box } = await t.upWithBox({ tickMs: 60_000 }, [], [say('A'), say('B')], [], editable({ tickMs: 60_000 }))
  const lead = await mac.thread(undefined, { title: 'Lead' })
  const there = await daemonId(box)
  for (const parentAt of [{ machine: 'other', thread: lead.id }, { machine: await daemonId(mac), thread: 'other' }]) {
    const lane = await box.call<ThreadInfo>('thread.start', { parentAt, title: 'Stale' })
    await box.send(lane.id, 'Private turn')
    await box.idle(lane.id)
    const key = `${there}/${lane.id}`
    const remote = { [key]: { machine: there, thread: lane.id, title: lane.title, project: '', at: Date.now(), taken: true } }
    await mac.call('lead.edit', { id: lead.id, patch: { remote } })
    await expect(mac.dispatch('lead.giveBack', { id: lead.id, lane: lane.id, there })).rejects.toMatchObject({ kind: 'not_found' })
    expect(await box.call('thread-reports.claim', { threads: [lane.id] })).toEqual({ taken: [lane.id], owned: [] })
    expect(await mac.call('lead.saved', { id: lead.id })).toMatchObject({ remote })
  }
}, 30_000)

it('handles remote lanes: unreachable refusal, give back, latest report, and sendBack', async () => {
  const { mac, box } = await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do remote', title: 'Remote fix', machine: 'box' }), say('Started.'),
    say('Noted 1.'), say('Noted 2.'), say('Noted 3.'), say('Noted 4.'),
  ], [say('Box v1'), say('Box v2'), say('Box v3'), say('Box v4')], [], editable({ tickMs: 100 }))
  const { here } = await linkedProject(t)
  const lead = await mac.thread('Start on box', { cwd: here, title: 'Lead' })
  const watched = await mac.watch<Board>(BOARD, { scope: lead.id })
  await mac.waitFor(lead.id, async () => (await said(lead.id, 'Box v1')) > 0, 'initial remote report')
  const [lane] = (await box.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  const boxId = await daemonId(box)
  const key = `${boxId}/${lane!.id}`

  await box.send(lane!.id, 'Private tweak')
  await box.idle(lane!.id)
  await watched.until((b) => Boolean(b.taken?.includes(key)), 'remote lane taken', 10_000)
  await mac.waitFor(lead.id, async () => (await said(lead.id, "is the user's now")) > 0, 'lead told remote taken')
  expect(await mac.transcript(lead.id)).not.toContain('Box v2')

  await openBoard(lead)
  await t.window!.until(() => Boolean(row('Remote fix')?.querySelector('.lead-board__giveback')), 'Give back drawn', 10_000)
  const boxState = async () => {
    const { sub, value } = await mac.call<{ sub: string; value: { state: string; label: string }[] }>('machines.watch', {})
    await mac.call('unwatch', { sub })
    return value.find((m) => m.label === 'box')?.state
  }
  await box.restart({
    model: [say('Box v3'), say('Box v4')],
    whileStopped: async () => {
      await mac.until(async () => (await boxState()) !== 'connected', 'box disconnected', 10_000)
      row('Remote fix')!.querySelector<HTMLButtonElement>('.lead-board__giveback')!.click()
      await t.window!.until(() => row('Remote fix')?.querySelector('.lead-board__failed')?.textContent?.includes('unreachable') ?? false, 'refusal shown', 10_000)
    },
  })
  await mac.until(async () => (await boxState()) === 'connected', 'box reconnected', 10_000)

  row('Remote fix')!.querySelector<HTMLButtonElement>('.lead-board__giveback')!.click()
  await watched.until((b) => !b.taken?.includes(key), 'remote taken cleared', 10_000)
  await t.window!.until(() => !row('Remote fix')?.querySelector('.lead-board__taken'), 'taken bar cleared', 10_000)
  expect(await box.call('thread-reports.claim', { threads: [lane!.id] })).toEqual({ taken: [], owned: [lane!.id] })
  const saved = await mac.call<{ remote?: Record<string, { taken?: boolean }> }>('lead.saved', { id: lead.id })
  expect(saved.remote?.[key]?.taken).toBeUndefined()
  await mac.waitFor(lead.id, async () => (await said(lead.id, `On the board, the user gave "Remote fix" (thread ${lane!.id} on box) back to you: it's yours again.`)) > 0, 'lead relayed')
  await mac.waitFor(lead.id, async () => (await said(lead.id, 'Box v2')) > 0, 'latest remote report recorded', 15_000)

  await mac.dispatch('lead.sendBack', { id: lead.id, lane: lane!.id, there: boxId, flag: 'proof', text: 'Polish remote' })
  await box.waitFor(lane!.id, async () => (await box.transcript(lane!.id)).includes('Polish remote'), 'remote sendBack delivered')
  await box.idle(lane!.id)
  await watched.stop()
}, 60_000)

it('skips both the takeover notice and its mark when handback wins the serialized post', async () => {
  const racingProfile = {
    ...profile({ tickMs: 60_000 }),
    'lead.ts': `import { lead } from ${JSON.stringify(LEAD_MODULE)}
const shipped = lead({ tickMs: 60_000 })
export default { ...shipped, setup(api) {
  let armed = false, hit, go
  const entered = new Promise((r) => { hit = r }), release = new Promise((r) => { go = r })
  const stored = api.state()
  api.method('lead.saved', ({ id }) => stored.get(id))
  api.method('lead.arm', () => { armed = true; return null })
  api.method('lead.wait', () => entered.then(() => true))
  api.method('lead.release', () => { go(); return null })
  return shipped.setup({ ...api, state: () => ({ ...stored, async update(id, edit) {
    if (armed && edit(await stored.get(id))?.outbox?.some(o => o.text.includes("is the user's now"))) {
      armed = false; hit(); await release
    }
    return stored.update(id, edit)
  } }) })
} }`,
  }
  const { mac, box } = await t.upWithBox({ tickMs: 60_000 }, [
    callTool('lane_start', { prompt: 'Do remote', title: 'Race remote', machine: 'box' }), say('Started.'),
    say('Ok 1'), say('Ok 2'), say('Ok 3'),
  ], [say('Box v1'), say('Box v2')], [], racingProfile)
  const { here } = await linkedProject(t)
  const lead = await mac.thread('Start remote', { cwd: here, title: 'Lead' })
  await mac.waitFor(lead.id, async () => (await said(lead.id, 'Box v1')) > 0, 'initial remote report', 15_000)
  const [lane] = (await box.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  const boxId = await daemonId(box)
  const key = `${boxId}/${lane!.id}`

  await mac.call('lead.arm', {})
  await box.send(lane!.id, 'User writes on box')
  await box.idle(lane!.id)
  await mac.call('lead.wait', {})
  await mac.dispatch('lead.giveBack', { id: lead.id, lane: lane!.id, there: boxId })
  await mac.call('lead.release', {})
  const watched = await mac.watch<Board>(BOARD, { scope: lead.id })
  await mac.send(lead.id, 'Poke via lead turn')
  await mac.idle(lead.id)
  await ticks(3)
  expect(await box.call('thread-reports.claim', { threads: [lane!.id] })).toEqual({ taken: [], owned: [lane!.id] })
  expect((await mac.call<{ remote?: Record<string, { taken?: boolean }> }>('lead.saved', { id: lead.id })).remote?.[key]?.taken).toBeUndefined()
  expect(watched.value.taken).toBeUndefined()
  await mac.waitFor(lead.id, async () => (await said(lead.id, 'Box v2')) > 0, 'post-race report')
  expect(await mac.transcript(lead.id)).not.toContain("is the user's now")
  await watched.stop()
}, 45_000)

it('refuses an older remote daemon lacking thread-reports.giveBack with Update Superego', async () => {
  const taken = new Set<string>()
  const oldReports: DaemonExtension = {
    name: 'thread-reports', version: '1.0.0',
    setup(s) {
      s.method('thread-reports.claim', (params) => {
        const threads = params.threads as string[]
        return { taken: threads.filter((id) => taken.has(id)), owned: threads.filter((id) => !taken.has(id)) }
      })
    },
  }
  const oldBox = t.box = await testDaemon({ model: [say('Box v1')], extensions: [...bundled, oldReports] })
  const mac = t.daemon = await testDaemon({
    profileName: 'lead', profile: profile({ tickMs: 100 }),
    model: [callTool('lane_start', { prompt: 'Work', title: 'Old box lane', machine: 'box' }), say('Started.'), say('Ok.')],
    extensions: [...bundled], reaches: [{ label: 'box', daemon: oldBox }],
  })
  const { here } = await linkedProject(t)
  const lead = await mac.thread('Start on old box', { cwd: here, title: 'Lead' })
  await mac.waitFor(lead.id, async () => (await mac.transcript(lead.id)).includes('Box v1'), 'initial remote report', 15_000)
  const [lane] = (await oldBox.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  const boxId = await daemonId(oldBox)
  taken.add(lane!.id)
  const watched = await mac.watch<Board>(BOARD, { scope: lead.id })
  await watched.until((b) => Boolean(b.taken?.includes(`${boxId}/${lane!.id}`)), 'marked taken', 10_000)
  await expect(mac.dispatch('lead.giveBack', { id: lead.id, lane: lane!.id, there: boxId })).rejects.toMatchObject({
    kind: 'unsupported', message: expect.stringContaining('Update Superego on box'),
  })
  await watched.stop()
}, 45_000)
