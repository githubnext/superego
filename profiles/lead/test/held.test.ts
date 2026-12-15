import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { callTool, say } from 'superego/testing'
import { BOARD, type Board } from '../shared.ts'
import { LEAD_MODULE, git, leadTest, profile, ticks } from './harness.ts'

const t = leadTest()
const baseline = ['A', 'C'].includes(process.env.HELD_TRIAL ?? '')
// Oracle: replacement wins before claim; ambiguous sends survive restart without replay.
function probe(cut: string) {
  return { ...profile({}), 'lead.ts': `import { lead } from ${JSON.stringify(process.env.HELD_SOURCE ?? LEAD_MODULE)}
const shipped = lead({ tickMs: 100 })
export default { ...shipped, setup(api) {
  const stored = api.state(), cut = '${cut}'
  let attempts = 0, swapped = false, staleClaim = false, release, interrupted = false, claimed = false, armed = false
  const gate = new Promise(resolve => { release = resolve })
  api.method('lead.arm', () => { armed = true; return null })
  api.method('lead.release', () => { release(); return null })
  api.method('lead.probe', async ({ id }) => ({ saved: await stored.get(id), attempts, swapped, interrupted, staleClaim }))
  async function send(run) {
    attempts++
    if (cut === 'overlap' || cut === 'follow') await gate
    if (cut === 'reject') throw Error('no reply')
    const result = await run()
    if (cut === 'lost') throw Error('reply lost')
    return result
  }
  return shipped.setup({ ...api,
    state: () => ({ ...stored, async update(id, edit) {
      let key
      try {
        return await stored.update(id, s => {
          const next = edit(s)
          if (Object.keys(next?.sending ?? {}).length) claimed = true
          if (cut === 'ack' && Object.keys(s?.sending ?? {}).length && !Object.keys(next.sending ?? {}).length) throw Error('ack failed')
          if (cut === 'race' && !swapped) {
            key = Object.keys(s?.held ?? {}).find(k => !next.held?.[k])
            if (key) throw Error('barrier')
          }
          return next
        })
      } catch (error) {
        if (!key || error.message !== 'barrier') throw error
        swapped = true
        await stored.update(id, s => ({ ...s, held: { ...s.held, [key]: { text: 'RevisionBeta', count: 1, at: Date.now(), revision: 'beta' } } }))
        return stored.update(id, s => {
          const next = edit(s)
          staleClaim = Boolean(next.sending?.[key])
          return next
        })
      }
    } }),
    threads: { ...api.threads, send: (...args) => send(() => api.threads.send(...args)) },
    machines: { ...api.machines, call: (...args) => args[1] === 'thread-reports.claim' && cut === 'taken' && armed ? Promise.resolve({ taken: ['2'] }) :
      args[1] === 'thread.read' && cut === 'retry' && claimed && !interrupted && (interrupted = true) ? Promise.reject(Error('preflight')) :
      args[1] === 'thread.send' ? send(() => api.machines.call(...args)) : api.machines.call(...args) },
  })
} }` }
}
async function project() {
  const here = t.repo()
  mkdirSync(join(here, '.superego'), { recursive: true })
  writeFileSync(join(here, '.superego', 'project.json'), JSON.stringify({ id: 'remote-lanes' }))
  git(here, 'add', '.')
  git(here, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'project')
  const there = join(t.dir('lead-box-'), 'checkout')
  execFileSync('git', ['clone', '-q', here, there])
  await t.daemon!.dispatch('project.create', { path: here })
  await t.box!.dispatch('project.create', { path: there })
  return { here, there }
}


for (const remote of [false, true]) {
  it.each(baseline ? ['reject', 'race'] : ['reject', 'race', 'lost', 'ack', ...remote ? ['taken', 'retry'] : ['overlap', 'follow']])(`${remote ? 'box' : 'local'} %s`, async cut => {
    const hold = t.hold('job')
    const extra = t.hold('extra')
    const lane = [callTool('bash', { command: hold.command }), say('Done'), say('Received')]
    const key = remote ? '2' : '10'
    const { mac, box } = await t.upWithBox({}, [
      ...remote ? [callTool('lane_start', { prompt: 'Job', machine: 'box' }), say('Started')] : lane.slice(0, 1),
      callTool('lane_send', { thread: key, text: 'RevisionAlpha' }), say('Held'),
      ...remote ? [say('Noted'), say('Noted')] : [say('Done'),
        ...cut === 'overlap' ? [callTool('lane_send', { thread: key, text: 'RevisionBeta' }), say('Queued')] : [],
        ...cut === 'follow' ? [callTool('bash', { command: extra.command }), say('Second')] : [],
        say('Received'), say('Received2')],
    ], remote ? lane : [], [], probe(cut))
    const { id } = remote ? await mac.thread('Start', { cwd: (await project()).here }) : await mac.thread(undefined, { title: 'Lead' })
    const target = remote ? box : mac
    if (!remote) await mac.call<ThreadInfo>('thread.start', { parent: id, title: 'Job', prompt: 'Start' })
    await target.until(async () => (await target.toolCalls(key)).length > 0, 'in bash')
    const read = () => mac.call<{ saved: { held?: object; sending?: object }; attempts: number; swapped: boolean }>('lead.probe', { id })
    await mac.send(id, 'Hold')
    expect(JSON.stringify((await read()).saved.held)).toContain('RevisionAlpha')
    await mac.call('lead.arm', {})
    hold.release()
    if (cut === 'taken') {
      await mac.until(async () => JSON.stringify((await read()).saved).includes('"taken":true'), 'takeover')
      await ticks(3)
      expect((await read()).attempts).toBe(0)
      console.log(remote, cut, JSON.stringify({ attempts: 0, held: 1 }))
      expect(JSON.stringify((await read()).saved.held)).toContain('RevisionAlpha')
      return
    }
    await mac.until(async () => (await read()).attempts > 0, 'attempted')
    if (cut === 'overlap') {
      await mac.send(id, 'Another')
      const during = await read()
      expect(during.attempts).toBe(1)
      expect(JSON.stringify(during.saved.held)).toContain('RevisionBeta')
      expect(JSON.stringify(during.saved.sending)).toContain('RevisionAlpha')
      await mac.call('lead.release', {})
      await mac.until(async () => (await mac.transcript(key)).includes('RevisionBeta'), 'second accepted')
    }
    if (cut === 'follow') {
      await mac.call('thread.send', { thread: key, text: 'More' })
      await mac.until(async () => (await mac.toolCalls(key)).length === 2, 'busy again')
      await mac.call('lead.release', {})
      await mac.until(async () => !Object.keys((await read()).saved.sending ?? {}).length, 'follow-up accepted')
      extra.release()
      await mac.until(async () => (await mac.transcript(key)).includes('RevisionAlpha'), 'follow-up drained')
    }
    await ticks(3)
    const observation = async () => {
      const transcript = await target.transcript(key)
      const { saved, attempts, swapped } = await read()
      return { attempts, swapped, held: Object.keys(saved.held ?? {}).length, claims: Object.keys(saved.sending ?? {}).length,
        alpha: transcript.split('RevisionAlpha').length - 1, beta: transcript.split('RevisionBeta').length - 1 }
    }
    const result = await observation()
    console.log(remote, cut, JSON.stringify(result))
    if (cut === 'retry') {
      expect(await read()).toMatchObject({ interrupted: true })
      expect(result).toEqual({ attempts: 1, swapped: false, held: 0, claims: 0, alpha: 1, beta: 0 })
      return
    }
    if (cut === 'overlap' || cut === 'follow') {
      const beta = Number(cut === 'overlap')
      expect(result).toEqual({ attempts: 1 + beta, swapped: false, held: 0, claims: 0, alpha: 1, beta })
      return
    }
    const race = cut === 'race'
    if (race) expect(await read()).toMatchObject({ staleClaim: false })
    expect(result).toEqual({ attempts: 1, swapped: race, held: 0, claims: baseline || race ? 0 : 1,
      alpha: cut === 'reject' || (race && !baseline) ? 0 : 1, beta: race && !baseline ? 1 : 0 })
    if (!baseline && !race) {
      const before = await mac.watch<Board>(BOARD, { scope: id })
      await before.until(b => Object.values(b.problems).some(p => p.includes('unconfirmed')), 'uncertainty before restart')
      await mac.restart({ model: 'echo' })
      const board = await mac.watch<Board>(BOARD, { scope: id })
      await board.until(b => Object.values(b.problems).some(p => p.includes('unconfirmed')), 'uncertainty visible')
      await ticks(4)
      expect(await observation()).toEqual({ ...result, attempts: 0 })
      const outstanding = (await read()).saved.sending!
      expect(JSON.stringify(outstanding)).toContain('RevisionAlpha')
      const [lane, { revision }] = Object.entries(outstanding)[0]!
      if (cut !== 'ack') {
        await mac.dispatch('lead.clearClaim', { id, lane, revision })
        expect((await read()).saved.sending).toEqual({})
      }
    }
  }, 30000)
}
