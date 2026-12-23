// Lead's lanes on a machine an extension owns and keeps (a cloud machine the user named), with two real daemons over
// home's own link: started, mirrored, landed and archived there as on any other; and asleep, which only the user ends:
// the lead is told to ask, and where the project's lanes run there, the board offers it.
import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { DaemonApi, DaemonExtension, MachineEntry, ProjectSettingInfo, ThreadInfo, Worktree } from 'superego'
import { callTool, say } from 'superego/testing'
import { PANE } from '../shared.ts'
import { git, leadTest, linkedProject, ticks } from './harness.ts'

const t = leadTest()
const commitIn = (file: string) => callTool('bash', { command: `echo ${file} > ${file} && git add ${file} && git -c user.email=t@t -c user.name=t commit -qm ${file}` })
const said = (thread: string, text: string) => t.said(thread, JSON.stringify(text).slice(1, -1))
const result = async (lead: string) => (await t.daemon!.toolCalls(lead)).at(-1)?.result?.text

/** An extension that owns "box", as Cloud machines does a kept one: claimed from the list, started and stopped by it. */
function owning() {
  let machines!: DaemonApi['machines']
  let running = true
  const asked: string[] = []
  const box = () => machines.list().find((m) => m.label === 'box')!
  return {
    asked, box,
    extension: { name: 'vms', version: '1.0.0', api: '^5.96', setup(superego: DaemonApi) {
      machines = superego.machines
      machines.own({
        look: async () => running ? 'running' : 'stopped',
        async start() { asked.push('start'); running = true },
        async stop() { asked.push('stop'); running = false },
        archive: async () => { throw new Error('not here') }, print: async () => '', delete: async () => {},
      }, { claim: [{ id: box().id, target: '', kind: { icon: 'cloud', noun: 'machine', detail: 'Cubicle' } }] })
    } } satisfies DaemonExtension,
    async sleep() {
      await machines.sleep(box().id)
      await t.daemon!.until(() => box().state === 'asleep' && !box().sleep?.pausing, 'box asleep')
    },
    wake: () => t.daemon!.dispatch('machine.wake', { id: box().id }),
  }
}
const connected = (vms: ReturnType<typeof owning>) => t.daemon!.until(() => vms.box().state === 'connected' && vms.box().owner === 'vms', 'box owned and linked to')

it('starts, lands and archives a lane on a kept machine; asleep between, it is not called unreachable, and says to ask the user', async () => {
  const vms = owning()
  await t.upWithBox({ tickMs: 100, awayMs: 200 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A', machine: 'box' }), say('Started A.'),
    say('Noted A.'),
    callTool('lane_land', { thread: '2' }), say('Asked.'),
    callTool('lane_start', { prompt: 'Do B', title: 'B', machine: 'box' }), say('Asked too.'),
    callTool('lane_list', {}), say('Listed.'),
    callTool('lane_land', { thread: '2' }), say('Landed A.'),
    callTool('lane_archive', { thread: '2' }), say('Archived A.'),
  ], [commitIn('a.md'), say('A done.')], [vms.extension])
  await connected(vms)
  const { here, there } = await linkedProject(t)
  const lead = await t.daemon!.thread('Start A', { cwd: here, title: 'Lead' })
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Noted A.')) > 0, 'A reported')
  const [a] = (await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt)
  const tree = a!.facts!.worktrees as Worktree
  const tip = git(tree.path, 'rev-parse', 'HEAD').trim()
  await t.daemon!.idle(lead.id)

  await vms.sleep()
  await ticks(6)
  await t.daemon!.send(lead.id, 'Land A')
  expect(await result(lead.id)).toContain('box is asleep: only the user can wake it, so ask them to')
  await t.daemon!.send(lead.id, 'Start B')
  expect(await result(lead.id)).toContain('box is asleep: only the user can wake it, so ask them to')
  await t.daemon!.send(lead.id, 'List them')
  expect(await result(lead.id)).toContain('unknown (box is asleep: ask the user to wake it)')
  // Nothing of the lead's woke it, nor was it told it's out of reach. Named outright, it's no matter for the board.
  expect(vms.asked).toEqual(['stop'])
  expect(await said(lead.id, 'box is unreachable')).toBe(0)
  const board = await t.daemon!.watch<{ asleep?: unknown; unreachable?: unknown }>('lead.board', { scope: lead.id })
  expect(board.value.asleep).toBeUndefined()
  expect(board.value.unreachable).toBeUndefined()
  await board.stop()

  await vms.wake()
  await t.daemon!.send(lead.id, 'Land A now')
  expect(await result(lead.id)).toContain(`Landed "A" (thread 2 on box)`)
  expect(git(here, 'rev-parse', 'HEAD').trim()).toBe(tip)
  await t.daemon!.send(lead.id, 'Archive A')
  expect((await t.box!.info(a!.id)).archived).toBe(true)
  expect(existsSync(tree.path)).toBe(false)
  expect(git(there, 'branch', '--list', tree.branch).trim()).toBe('')
}, 60_000)

it("where the project's lanes run on one that's asleep, the board says so with Wake; awake, the lead starts it", async () => {
  const vms = owning()
  await t.upWithBox({ tickMs: 100 }, [
    callTool('lane_start', { prompt: 'Do A', title: 'A' }), say('Asked.'),
    callTool('lane_start', { prompt: 'Do A', title: 'A' }), say('Started A.'),
    say('Noted.'),
  ], [say('A done.')], [vms.extension])
  await connected(vms)
  const { here } = await linkedProject(t)
  const lead = await t.daemon!.thread(undefined, { cwd: here, title: 'Lead' })
  const boxId = (vms.box() as MachineEntry).machine!.id
  // A kept machine is one of the choices, asleep or not.
  const settings = await t.daemon!.watch<ProjectSettingInfo[]>('project.settings')
  const offered = await settings.until((all) => all.some((s) => s.key === 'leadLanesMachine'), 'offered')
  expect(offered.find((s) => s.key === 'leadLanesMachine')).toMatchObject({ schema: { anyOf: [{ const: boxId, title: 'box' }] } })
  await settings.stop()
  await t.daemon!.dispatch('project.update', { id: 'remote-lanes', here: { leadLanesMachine: boxId } })
  await vms.sleep()
  await t.daemon!.send(lead.id, 'Start A')
  expect(await result(lead.id)).toMatch(/box is asleep: only the user can wake it, so ask them to\. It's where .*'s lanes run \(Project settings → Lanes run on\)/)
  const window = await t.showBoard(await t.daemon!.info(lead.id))
  const pane = await window.render({ pane: { kind: PANE }, thread: lead.id })
  const says = () => (pane.container.textContent ?? '').includes('box is asleep')
  await window.until(says, 'the board to say so')
  expect(vms.asked).toEqual(['stop'])
  ;[...pane.container.querySelectorAll('button')].find((b) => b.textContent === 'Wake')!.click()
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'box is awake: start "A" there now.')) > 0, 'the lead told')
  await t.daemon!.waitFor(lead.id, async () => (await said(lead.id, 'Started A.')) > 0, 'the lane started')
  expect(vms.asked).toEqual(['stop', 'start'])
  await window.until(() => !says(), 'the board to let it go')
  expect((await t.box!.call<ThreadInfo[]>('thread.list', {})).filter((l) => l.parentAt).map((l) => l.title)).toEqual(['A'])
}, 60_000)
