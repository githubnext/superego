// This computer's daemon as a process of its own, to be killed: owns a machine that runs elsewhere (its owner asks
// HOME_CONTROL to start and stop it), claimed from its machines.json as HOME_MACHINE. `vms.sleep` puts it to sleep;
// `vms.arm { writes }` has it killed right after that many more writes of what's held and how its machine stands
// (`HOME_COUNTED`: of these tables instead). With `HOME_ARCHIVES`, its machine is put away too: what that takes is asked
// of HOME_CONTROL as well.
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { listen, openDaemon, defineAction, defineDaemonExtension, type DaemonApi } from '@superegotools/daemon'
import { defineApp, int, obj, type Json } from '@superegotools/protocol'
import { machineHub } from '../../src/index.ts'

const { HOME_DIR: dataDir = '', HOME_SOCKET: socket = '', HOME_CONTROL: control = '', HOME_MACHINE: machine = '', HOME_COUNTED: counted = 'held|sent|machines', HOME_ARCHIVES: archives } = process.env
let left = Infinity
const wrote = () => { if (--left === 0) process.kill(process.pid, 'SIGKILL') }
const COUNTED = new RegExp(`^(INSERT( OR REPLACE)? INTO|UPDATE|DELETE FROM) (${counted})\\b`)
const { prepare, exec } = DatabaseSync.prototype
DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string, ...rest) {
  const statement = prepare.call(this, sql, ...rest) as StatementSync
  if (!COUNTED.test(sql)) return statement
  const run = statement.run.bind(statement)
  statement.run = ((...values: Parameters<StatementSync['run']>) => { const done = run(...values); wrote(); return done }) as StatementSync['run']
  return statement
}
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) { exec.call(this, sql); if (sql === 'COMMIT' && this.location()?.endsWith('away.sqlite')) wrote() }

const ask = async (what: string, ...params: unknown[]) => {
  const answer = await fetch(`${control}/${what}`, { method: 'POST', body: JSON.stringify(params) })
  if (!answer.ok) throw new Error(await answer.text())
  return answer.text()
}
const json = async <T>(what: string, ...params: unknown[]) => { const said = await ask(what, ...params); return (said && said !== 'undefined' ? JSON.parse(said) : undefined) as T }
type MachineOwner = Parameters<DaemonApi['machines']['own']>[0]
type Brought = Awaited<ReturnType<MachineOwner['archive']>>
const app = defineApp({ name: 'owned', id: 'ownedtest' })
const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
  superego.machines.own({
    look: async () => await ask('look') as 'running', start: async () => { await ask('start') }, stop: async () => { await ask('stop') },
    archive: async () => { throw new Error('not here') }, print: async () => '', delete: async () => {},
    ...(archives ? {
      stop: (id, _call, pack) => json<{ sleep: string }>('stop', id, null, pack), pack: (at) => json<Json>('pack', at), slept: (id) => json<string>('slept', id),
      archive: (at) => json<Brought>('archive', at), print: (id, options) => json<string>('print', id, options), delete: (id) => json<void>('delete', id),
    } satisfies Partial<MachineOwner> : {}),
  }, { claim: [{ id: machine, target: '', kind: { icon: 'cloud', noun: 'VM' } }] })
  superego.action(defineAction({ id: 'vms.sleep', title: 'Sleep', runs: 'machine', async run() { await superego.machines.sleep(machine); return null } }))
  superego.action(defineAction({ id: 'vms.arm', title: 'Die', runs: 'machine', params: obj({ writes: int() }), run({ writes }) { left = writes; return null } }))
} })
const daemon = await openDaemon({ app, dataDir, defaultCwd: dataDir, agentsDir: dataDir, extensions: [vms], secrets: 'file', reach: (self) => machineHub({ app, dataDir, self }) })
await listen(daemon, socket)
console.log('listening')
