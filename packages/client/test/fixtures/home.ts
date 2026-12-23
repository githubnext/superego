// This computer's daemon as a process of its own, to be killed: owns a machine that runs elsewhere (its owner asks
// HOME_CONTROL to start and stop it), claimed from its machines.json as HOME_MACHINE. `vms.sleep` puts it to sleep;
// `vms.arm { writes }` has it killed right after that many more writes of what's held and how its machine stands.
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { listen, openDaemon, defineAction, defineDaemonExtension } from '@superegotools/daemon'
import { defineApp, int, obj } from '@superegotools/protocol'
import { machineHub } from '../../src/index.ts'

const { HOME_DIR: dataDir = '', HOME_SOCKET: socket = '', HOME_CONTROL: control = '', HOME_MACHINE: machine = '' } = process.env
let left = Infinity
const wrote = () => { if (--left === 0) process.kill(process.pid, 'SIGKILL') }
const COUNTED = /^(INSERT( OR REPLACE)? INTO|UPDATE|DELETE FROM) (held|sent|machines)\b/
const { prepare, exec } = DatabaseSync.prototype
DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string, ...rest) {
  const statement = prepare.call(this, sql, ...rest) as StatementSync
  if (!COUNTED.test(sql)) return statement
  const run = statement.run.bind(statement)
  statement.run = ((...values: Parameters<StatementSync['run']>) => { const done = run(...values); wrote(); return done }) as StatementSync['run']
  return statement
}
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) { exec.call(this, sql); if (sql === 'COMMIT' && this.location()?.endsWith('away.sqlite')) wrote() }

const ask = async (what: string) => {
  const answer = await fetch(`${control}/${what}`)
  if (!answer.ok) throw new Error(await answer.text())
  return answer.text()
}
const app = defineApp({ name: 'owned', id: 'ownedtest' })
const vms = defineDaemonExtension({ name: 'vms', version: '1.0.0', api: '^5.96', setup(superego) {
  superego.machines.own({
    look: async () => await ask('look') as 'running', start: async () => { await ask('start') }, stop: async () => { await ask('stop') },
    archive: async () => { throw new Error('not here') }, print: async () => '', delete: async () => {},
  }, { claim: [{ id: machine, target: '', kind: { icon: 'cloud', noun: 'VM' } }] })
  superego.action(defineAction({ id: 'vms.sleep', title: 'Sleep', runs: 'machine', async run() { await superego.machines.sleep(machine); return null } }))
  superego.action(defineAction({ id: 'vms.arm', title: 'Die', runs: 'machine', params: obj({ writes: int() }), run({ writes }) { left = writes; return null } }))
} })
const daemon = await openDaemon({ app, dataDir, defaultCwd: dataDir, agentsDir: dataDir, extensions: [vms], secrets: 'file', reach: (self) => machineHub({ app, dataDir, self }) })
await listen(daemon, socket)
console.log('listening')
