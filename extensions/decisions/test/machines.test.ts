// A lane on another machine, each machine a real daemon (testDaemon's `reaches`): each keeps the decisions of its own
// threads, and nothing of them crosses, either way.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Decision, MachineEntry, ThreadInfo } from '@superegotools/protocol'
import { callTool, say, testDaemon, type TestDaemon } from '@superegotools/sdk/testing'
import decisions from '../src/daemon.ts'
import { ACTIONS, RECORDS } from '../src/shared.ts'

const open: TestDaemon[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const daemon of open.splice(0).reverse()) await daemon.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A machine with a checkout of the project, its project file naming it: the same project on each. */
async function machine(model: NonNullable<Parameters<typeof testDaemon>[0]>['model'], reaches: { label: string; daemon: TestDaemon }[] = []) {
  const daemon = await testDaemon({ extensions: [decisions], model, reaches })
  open.push(daemon)
  const cwd = mkdtempSync(join(tmpdir(), 'decisions-'))
  dirs.push(cwd)
  mkdirSync(join(cwd, '.superego'))
  writeFileSync(join(cwd, '.superego', 'project.json'), JSON.stringify({ id: 'shop' }))
  await daemon.dispatch('project.create', { path: cwd })
  const id = (await daemon.call<{ value: MachineEntry[] }>('machines.watch', {})).value.find((m) => m.id === 'local')!.machine!.id
  return { daemon, cwd, id, records: async () => (await daemon.watch<Decision[] | null>(RECORDS, { scope: 'shop' })).value ?? [] }
}

it('keeps what a lane elsewhere decided on that machine alone, and has it say so in its report', async () => {
  const box = await machine([callTool('decide', { choice: 'From the lane', instead: 'the other', why: 'Because.', weight: 'notable' }), say('Done.')])
  const mac = await machine([say('Hi.')], [{ label: 'box', daemon: box.daemon }])
  const lead = await mac.daemon.thread('Hi', { cwd: mac.cwd, title: 'Lead' })
  const before = await mac.daemon.transcript(lead)
  const lane = await box.daemon.call<ThreadInfo>('thread.start', { cwd: box.cwd, title: 'GitHub', prompt: 'Go', parentAt: { machine: mac.id, thread: lead.id } })
  await box.daemon.idle(lane)
  expect((await box.daemon.toolCalls(lane))[0]!.result!.text).toContain('put “Decided:”')
  expect(await box.records()).toMatchObject([{ number: 1, choice: 'From the lane' }])
  // Changed there, it's that machine's thread that hears; nothing of either is here.
  await box.daemon.dispatch(ACTIONS.change, { id: 'D1', text: 'My way' })
  await box.daemon.until(async () => (await box.daemon.transcript(lane)).includes('The user changed D1'), 'the lane told')
  await new Promise((resolve) => { setTimeout(resolve, 400) })
  expect(await mac.records()).toEqual([])
  expect(await mac.daemon.transcript(lead)).toBe(before)
}, 30_000)
