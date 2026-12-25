// Machines for test/cloud-real.mjs: `node cloud-setup.mjs <home>`. "VMs" on this computer, each a daemon of its own in a
// folder of its own, reached the way a real one is, with ssh: a stand-in `ssh` runs its command in the machine's folder
// while the machine runs, refuses while it's stopped, and writes down each time it's reached for (`cloud/ssh.log`). The
// extension that makes them is an installed one, a real owner (`superego.place`, `machines.own`): it clones, asks about
// what isn't committed, brings the branch home and prints with real git. The scene steers it by files in `cloud/`:
// `hold` (preparing waits), `fail` (what it, or starting a stopped one, fails with).
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [home] = process.argv.slice(2)
const write = (path, text, mode) => { mkdirSync(join(home, path, '..'), { recursive: true }); writeFileSync(join(home, path), text); if (mode) chmodSync(join(home, path), mode) }

const superego = new URL('../../bin/superego.ts', import.meta.url).pathname
write('bin/superego', `#!/bin/bash\nexec '${process.execPath}' '${superego}' "$@"\n`, 0o755)
write('bin/ssh', `#!/bin/bash
while [ $# -gt 0 ]; do case "$1" in
  -O) exit 255 ;;
  --) shift; break ;;
  -o|-p|-l|-i|-F|-S) shift 2 ;;
  -*) shift ;;
  *) break ;;
esac; done
vm='${home}/vms/'"\${1#*@}"; shift
[ "$1" = -- ] && shift
[ -e "$vm/running" ] || { echo "STOPPED $*" >> '${home}/cloud/ssh.log'; echo 'ssh: connect to host: Connection refused' >&2; exit 255; }
echo "running $*" >> '${home}/cloud/ssh.log'
exec env SUPEREGO_HOME="$vm/superego" sh -c "$*"
`, 0o755)
write('cloud/ssh.log', '')
write('user-extensions/vms/daemon.ts', `import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { defineAction, defineDaemonExtension, obj, str } from 'superego'

const HOME = ${JSON.stringify(home)}
const KIND = { icon: 'cloud', detail: 'Cubicle', noun: 'VM' }
const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, '-c', 'user.name=me', '-c', 'user.email=me@example.com', ...args])).stdout.trim()
const dir = (name: string) => join(HOME, 'vms', name)
const repoOf = (name: string) => join(dir(name), 'hamster-farm')
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Its Superego, stopped: as a machine's is as it goes down. */
async function kill(name: string) {
  const owner = join(dir(name), 'superego', 'daemon.owner')
  if (!existsSync(owner)) return
  const { pid } = JSON.parse(readFileSync(owner, 'utf8'))
  try { process.kill(pid, 'SIGTERM') } catch (error) { if ((error as { code?: string }).code !== 'ESRCH') throw error; return }
  for (;;) { try { process.kill(pid, 0) } catch { return } await wait(50) }
}
const print = async (name: string) => {
  const files = (await git(repoOf(name), 'status', '--porcelain', '-uall')).split('\\n').filter(Boolean).map((line) => line.replace(/^.. ?/, ''))
  const contents = files.map((file) => [file, existsSync(join(repoOf(name), file)) ? readFileSync(join(repoOf(name), file), 'utf8') : null])
  return { files, print: createHash('sha256').update(await git(repoOf(name), 'for-each-ref')).update(await git(repoOf(name), 'rev-parse', 'HEAD')).update(JSON.stringify(contents)).digest('hex') }
}

export default defineDaemonExtension({
  name: 'vms', title: 'Cloud VMs', description: 'VMs for the look scene.', api: '^5.96',
  setup(superego) {
    const entry = (id: string) => superego.machines.list().find((m) => m.id === id)
    /** A machine's name at its provider: what it was made for, written down as it's added. */
    const names = join(HOME, 'cloud', 'names.json')
    const known = (): Record<string, { name: string; from?: string; branch?: string }> => existsSync(names) ? JSON.parse(readFileSync(names, 'utf8')) : {}
    const nameOf = (id: string) => known()[id]!.name
    superego.machines.own({
      async look(id) { const name = known()[id]?.name; if (!name) throw new Error('Not written down yet'); return !existsSync(dir(name)) ? 'gone' : existsSync(join(dir(name), 'running')) ? 'running' : 'stopped' },
      async start(id) { await wait(1500); if (existsSync(join(HOME, 'cloud', 'fail'))) throw new Error(readFileSync(join(HOME, 'cloud', 'fail'), 'utf8')); writeFileSync(join(dir(nameOf(id)), 'running'), '') },
      async stop(id) { await kill(nameOf(id)); rmSync(join(dir(nameOf(id)), 'running'), { force: true }) },
      async print(id, { last }) { if (last) await kill(nameOf(id)); return (await print(nameOf(id))).print },
      async delete(id) { await kill(nameOf(id)); rmSync(dir(nameOf(id)), { recursive: true, force: true }) },
      async archive({ machine }, job) {
        const { name, from, branch } = known()[machine]!
        const repo = repoOf(name)
        const before = await print(name)
        if (before.files.length) {
          const choice = await job.ask({ id: 'dirty:' + before.print, title: 'Commit ' + before.files.length + ' file' + (before.files.length === 1 ? '' : 's') + ' before archiving?', detail: 'Anything not committed is deleted with the VM.', items: before.files, dialog: true,
            choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them', style: 'danger' }, { id: 'commit', label: 'Commit and archive', style: 'primary' }] })
          if (choice === 'commit') { await git(repo, 'add', '-A'); await git(repo, 'commit', '-qm', 'Fix the offline earnings') }
        }
        job.step('Bringing ' + branch + ' to this computer')
        while (existsSync(join(HOME, 'cloud', 'hold'))) await wait(50)
        if (existsSync(join(HOME, 'cloud', 'fail'))) throw new Error(readFileSync(join(HOME, 'cloud', 'fail'), 'utf8'))
        await git(from!, 'fetch', '-q', repo, branch + ':refs/heads/' + branch)
        const commits = [...new Set((await git(repo, 'for-each-ref', '--format=%(objectname)', 'refs/heads')).split('\\n'))]
        const count = (await git(repo, 'rev-list', '--count', 'main..' + branch))
        return { print: (await print(name)).print, checkouts: [{ checkout: from!, commits }], ended: { title: branch + ' is on this computer', detail: count + ' commit' + (count === '1' ? '' : 's') + '.', next: { cwd: from!, options: { worktrees: { base: branch! } } } } }
      },
    })
    superego.place({
      id: 'vms', label: 'New cloud VM', kind: KIND, starting: 'Starting a cloud VM', failed: 'Couldn’t start a cloud VM',
      offer: () => true, describe: () => ({ note: 'main as it is on this computer' }),
      async prepare(start, job) {
        const name = 'vm-' + start.id.slice(6, 14)
        const repo = repoOf(name)
        job.step('Running .agents/setup')
        job.log('+ pnpm install --frozen-lockfile\\nPackages: +214\\n')
        while (existsSync(join(HOME, 'cloud', 'hold'))) { if (job.signal.aborted) throw new Error('given up'); await wait(50) }
        if (existsSync(join(HOME, 'cloud', 'fail'))) throw new Error(readFileSync(join(HOME, 'cloud', 'fail'), 'utf8'))
        if (!existsSync(repo)) {
          mkdirSync(dir(name), { recursive: true })
          await run('git', ['clone', '-q', start.cwd, repo])
          await git(repo, 'checkout', '-q', '-b', start.branch!, start.from!.commit)
        }
        writeFileSync(join(dir(name), 'running'), '')
        const id = superego.machines.list().find((m) => m.thread === start.id)?.id ?? (await superego.machines.add({ label: start.title, target: 'me@' + name, kind: KIND, thread: start.id })).id
        writeFileSync(names, JSON.stringify({ ...known(), [id]: { name, from: start.cwd, branch: start.branch } }))
        // Its project there is this computer's, as for any machine that has it: the thread is listed under it.
        while (entry(id)?.state !== 'connected') { if (job.signal.aborted) throw new Error('given up'); await wait(50) }
        const record = (await superego.dispatch('project.records', {}) as { id: string }[]).find((project) => project.id === start.project)
        if (record) await superego.machines.call(id, 'project.join', { project: record as never, path: repo })
        return { machine: id, cwd: repo }
      },
      async discard(id) { const name = 'vm-' + id.slice(6, 14); if (existsSync(dir(name))) { await kill(name); rmSync(dir(name), { recursive: true, force: true }) } },
    })
    superego.action(defineAction({ id: 'vms.sleep', title: 'Let a VM sleep', expose: ['ui'], params: obj({ machine: str() }), run: async ({ machine }) => { if (!entry(machine)) throw new Error('No such VM'); return superego.machines.sleep(machine) } }))
  },
})
`)
// Its UI half, here alone (no VM has the extension): what it knows of a VM, over the composer of the VM's own thread.
write('user-extensions/vms/ui.tsx', `import { defineUiExtension } from 'superego/ui'
export default defineUiExtension({
  name: 'vms', api: '^5.96',
  setup(superego) {
    superego.slot('composer.above', ({ machine, thread }) => machine.owner === 'vms' && machine.thread === thread.id
      ? <p className="vms-setup" style={{ margin: '0 0 var(--superego-space-2)', color: 'var(--superego-muted)', fontSize: 'var(--superego-text-sm)' }}>.agents/setup exited 1</p> : null)
  },
})
`)
