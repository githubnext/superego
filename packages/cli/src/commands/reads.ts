// `get` and `call`: what extensions publish to be read (`superego.value`, `scopedValue`, `state`'s `publish`; `superego.method`),
// from the command line. Only what its extension offers there (`expose: ['cli']`), as `extension.inspect` says: never the
// core's own methods or values, one its author didn't offer, or an action, which `do` runs by its exposure and consent.
// What's asked is then an ordinary call by its own name, so the daemon and the machines between judge it as any client's.
import { resolve } from 'node:path'
import { within } from '@superegotools/client'
import { offers, RpcError, type ExtensionReads, type Hello, type Json, type Notifications } from '@superegotools/protocol'
import type { Call } from '../command.ts'
import type { CliRuntime, Machine } from '../runtime.ts'
import { parseDo } from './misc.ts'

/** How long a value kept with a thread may take to be read in. */
const READ_IN = 10_000

/** What the extensions set up on a machine say the command line may read. */
async function offered(machine: Machine, call: Call, hello: Hello): Promise<ExtensionReads> {
  if (!offers(hello, 'cli-reads')) throw new RpcError('unsupported', `${machine.label} runs a Superego that doesn't say what the command line may read: update it`)
  const reads = (await call('extension.inspect', {})).extensions.flatMap((e) => e.state === 'set up' && e.reads ? [e.reads] : [])
  return { methods: reads.flatMap((r) => r.methods), values: reads.flatMap((r) => r.values) }
}

const notOffered = (rt: CliRuntime, machine: Machine, what: string) => new RpcError('not_exposed', `No extension on ${machine.label} offers the command line ${what}`, {
  hint: `What each offers: ${rt.app.id} extensions. A profile's are there once it has loaded, and offered by its \`expose: ['cli']\`.`,
})

/** A read's answer: text as it is, anything else as JSON. */
const printRead = (rt: CliRuntime, value: Json) => rt.print(value, () => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2)))

export async function getCommand(rt: CliRuntime, [key, ...more]: string[], values: { machine?: string; thread?: string; folder?: string; scope?: string }) {
  if (!key || more.length) throw new RpcError('usage', `${rt.app.id} get <value> [--thread <id>|--folder <dir>|--scope <scope>]`)
  const scopes = [values.thread, values.folder, values.scope].filter((s) => s !== undefined)
  if (scopes.length > 1) throw new RpcError('usage', 'One of --thread, --folder and --scope')
  if (scopes[0] === '') throw new RpcError('usage', '--thread, --folder and --scope take a value')
  const machine = await rt.resolveMachine(values.machine)
  // A folder as a path from here; another machine's as it is there.
  const scope = values.folder !== undefined && !machine.remote ? resolve(values.folder) : scopes[0]
  const { transport: { peer, close }, hello } = await rt.connect(machine)
  const call: Call = (method, params) => peer.call(method, params)
  try {
    const found = (await offered(machine, call, hello)).values.find((v) => v.name === key)
    if (!found) throw notOffered(rt, machine, `a live value ${key}`)
    if (!found.by && scope !== undefined) throw new RpcError('usage', `${key} is one value for the whole machine: leave the scope out`)
    // Kept with each thread, and read in as one is watched: null until then, so it's waited for.
    const kept = found.by === 'thread'
    if (kept && scope === undefined) throw new RpcError('usage', `${key} is kept with each thread: say which with --thread`)
    const heard = new Map<string, Json>()
    let changed = () => {}
    peer.on('value.changed', ({ sub, value }: Notifications['value.changed']) => { heard.set(sub, value); changed() })
    const { sub, value } = await call('value.watch', { key, ...(scope !== undefined ? { scope } : {}) })
    if (!kept || value !== null) return printRead(rt, value)
    const read = new Promise<Json>((done) => {
      changed = () => { const now = heard.get(sub); if (now !== undefined && now !== null) done(now) }
      changed()
    })
    printRead(rt, await within(read, READ_IN, () => new RpcError('timeout', `${key} for ${scope} wasn't read in ${READ_IN / 1000}s`, { hint: `Its extension may be off for that thread: ${rt.app.id} extensions --thread ${scope}` })))
  } finally {
    close()
  }
}

export async function callCommand(rt: CliRuntime, argv: string[]) {
  const { id, machine: name, json, params } = parseDo(argv)
  rt.json = json
  if (!id) throw new RpcError('usage', `${rt.app.id} call <method> [--<param> <value>...]; list them with: ${rt.app.id} extensions`)
  const machine = await rt.resolveMachine(name)
  const answer = await rt.on(machine, async (call, hello) => {
    if (!(await offered(machine, call, hello)).methods.includes(id)) {
      const action = (await call('action.list', {})).find((a) => a.id === id)
      if (!action) throw notOffered(rt, machine, `a method ${id}`)
      throw new RpcError('not_exposed', `${id} is an action, not a method`, action.expose.includes('cli') ? { hint: `Run it: ${rt.app.id} do ${id}` } : {})
    }
    // An extension's method: no name the core's typed methods have.
    return (call as (method: string, params: unknown) => Promise<Json>)(id, params)
  })
  printRead(rt, answer)
}
