// Web access, actions/do, asking home, MCP server, layout inspection, and renderer profiling commands.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderUnicodeCompact } from 'uqr'
import { appSocketPath, connectSocket, isListening } from '@superegotools/daemon/client'
import { RpcError, type ActionInfo, type AppConfig, type Json } from '@superegotools/protocol'
import { table, type CliRuntime } from '../runtime.ts'

// ── Web access ──────────────────────────────────────────────────────────────────────────────────────────────────────

function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`
  return `${Math.floor(minutes / 1440)} days ago`
}

type WebDevice = { id: string; name: string; lastSeen: number; address: string; tailscale?: true; waiting?: true }

function formatDeviceLabel(d: WebDevice, app: AppConfig): string {
  if (d.waiting) return `${d.name} (Tailscale, waiting: ${app.id} web approve ${d.id})`
  if (d.tailscale) return `${d.name} (Tailscale)`
  return d.name
}

export async function webCommand(rt: CliRuntime, sub: string | undefined, rest: string[], values: { machine?: string }) {
  const machine = await rt.resolveMachine(values.machine)
  if (sub === 'pair') {
    const ticket = await rt.runAction<{ link: string; code: string; expires: number }>(machine, 'web.pair')
    return rt.print(ticket, () => {
      if (process.stdout.isTTY) console.log(renderUnicodeCompact(ticket.link, { border: 2 }))
      console.log(`Open ${ticket.link}`)
      console.log(`or enter ${ticket.code} on the device. Works once, for 5 minutes.`)
    })
  }
  if (sub === 'devices') {
    const devices = await rt.runAction<WebDevice[]>(machine, 'web.devices')
    return rt.print(devices, () => {
      if (!devices.length) return console.log(`No devices paired. Pair one: ${rt.app.id} web pair`)
      table(devices.map((d) => [d.id, formatDeviceLabel(d, rt.app), ago(d.lastSeen), d.address]))
    })
  }
  if (sub === 'approve') {
    if (!rest[0]) throw new RpcError('usage', `${rt.app.id} web approve <device>`)
    const device = await rt.runAction<{ name: string }>(machine, 'web.approve', { id: rest[0] })
    return rt.print(device, () => console.log(`Approved ${device.name}`))
  }
  if (sub === 'revoke') {
    if (!rest[0]) throw new RpcError('usage', `${rt.app.id} web revoke <device>`)
    await rt.runAction(machine, 'web.revoke', { id: rest[0] })
    return rt.print({ ok: true }, () => console.log(`Unpaired ${rest[0]}`))
  }
  if (sub === 'rename') {
    if (!rest[0] || !rest[1]) throw new RpcError('usage', `${rt.app.id} web rename <device> <name>`)
    const device = await rt.runAction(machine, 'web.rename', { id: rest[0], name: rest.slice(1).join(' ') })
    return rt.print(device, () => console.log(`Renamed ${rest[0]}`))
  }
  throw new RpcError('usage', sub ? `Unknown: ${rt.app.id} web ${sub}` : `${rt.app.id} web pair|devices|approve|revoke|rename`)
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A one-line signature for an action's params: `id* text whenBusy?=steer|followUp`. */
function signature(schema: ActionInfo['params']): string {
  const props = (schema as { properties?: Record<string, { enum?: unknown[]; type?: unknown }> } | undefined)?.properties
  if (!props) return ''
  const required = new Set((schema as { required?: string[] }).required ?? [])
  return Object.entries(props).map(([key, p]) => `${key}${required.has(key) ? '' : '?'}${p.enum ? '=' + p.enum.join('|') : ''}`).join(' ')
}

export async function actionsCommand(rt: CliRuntime, sub: string | undefined, values: { machine?: string; all?: boolean }) {
  const machine = await rt.resolveMachine(values.machine)
  if (sub === 'log') {
    const log = await rt.on(machine, (call) => call('action.log', {}))
    return rt.print(log, () => table(log.map((e) => [new Date(e.at).toLocaleTimeString(), e.ok ? '✓' : '✗', e.id, e.source, `${e.ms}ms`, e.error ?? JSON.stringify(e.params ?? {})])))
  }
  if (sub) throw new RpcError('usage', `Unknown: ${rt.app.id} actions ${sub}`)
  const list = (await rt.on(machine, (call) => call('action.list', {}))).filter((a) => values.all || a.expose.includes('cli'))
  rt.print(list, () => table(list.map((a) => [a.id, signature(a.params), a.title])))
}

/** `do <id> [-m machine] [--json] [--params json] [--key value | --key=value | --flag]...`, parsed by hand: keys are the action's (or, for `call`, the method's). */
export function parseDo(argv: string[]): { id?: string; machine?: string; json: boolean; params: Record<string, unknown> } {
  const out: { id?: string; machine?: string; json: boolean; params: Record<string, unknown> } = { json: false, params: {} }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '-m' || arg === '--machine') { out.machine = argv[++i]; continue }
    if (arg === '--json') { out.json = true; continue }
    if (arg === '--params') {
      const parsed: unknown = JSON.parse(argv[++i] ?? '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RpcError('usage', '--params takes a JSON object')
      Object.assign(out.params, parsed)
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq > 0) { out.params[arg.slice(2, eq)] = arg.slice(eq + 1); continue }
      const next = argv[i + 1]
      out.params[arg.slice(2)] = next === undefined || next.startsWith('--') ? true : (i++, next)
      continue
    }
    if (out.id) throw new RpcError('usage', `One at a time; got "${out.id}" and "${arg}"`)
    out.id = arg
  }
  return out
}

export async function doCommand(rt: CliRuntime, argv: string[]) {
  const parsed = parseDo(argv)
  rt.json = parsed.json
  if (!parsed.id) throw new RpcError('usage', `${rt.app.id} do <action> [--<param> <value>...]; list them with: ${rt.app.id} actions`)
  const result = await rt.runAction(await rt.resolveMachine(parsed.machine), parsed.id, parsed.params)
  rt.print(result ?? { ok: true }, () => { if (result !== undefined && result !== null) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2)) })
}

/** How long an answer from the computer this machine belongs to may take: a little over what its daemon gives it. */
const HOME_ANSWER = 25_000

/** `ask-home`: this machine's daemon asked to ask the computer it belongs to (`home.ask`). Never started for it, and never another's. */
export async function askHomeCommand(rt: CliRuntime, [name, given, ...more]: string[], machine: string | undefined) {
  if (!name || more.length) throw new RpcError('usage', `${rt.app.id} ask-home <question> ['<json>'|-]`)
  if (machine) throw new RpcError('usage', `${rt.app.id} ask-home asks for this machine alone`)
  let text = given
  if (given === '-') { text = ''; for await (const chunk of process.stdin) text += chunk }
  let params: Json | undefined
  // Its own words would quote what couldn't be read.
  try { params = text ? JSON.parse(text) as Json : undefined } catch { throw new RpcError('usage', 'What goes with a question is JSON') }
  const answer = await rt.on(await rt.resolveMachine(undefined), (call) => call('home.ask', { name, ...(params !== undefined ? { params } : {}) }), { start: false, deadline: HOME_ANSWER })
  console.log(JSON.stringify(answer))
}

// ── MCP, layout, app profile ────────────────────────────────────────────────────────────────────────────────────────

/** `mcp`: an MCP server on stdio for one machine (mcp.ts), loaded only for this command. */
export async function mcpCommand(rt: CliRuntime, name: string | undefined) {
  const machine = await rt.resolveMachine(name)
  const { serveMcp } = await import('../mcp.ts')
  await serveMcp({ app: rt.app, label: machine.remote ? machine.label : 'this computer', connect: (label) => rt.connect(machine, { client: `${rt.app.id}-outside`, label }) })
  process.exit(0)
}

/**
 * The app's layout as text (`layout.json`, which the desktop app keeps beside its settings): its path, then the file,
 * whose head lists the views the window declared and the places each fits.
 */
export function layoutCommand(rt: CliRuntime) {
  const file = join(rt.dataDir, 'layout.json')
  if (!existsSync(file)) throw new RpcError('not_found', `No ${file} yet: ${rt.app.name}'s window writes it once it's open`)
  const content = readFileSync(file, 'utf8')
  rt.print({ file, content }, () => console.log(`${file}\n\n${content.trimEnd()}`))
}

/** A renderer profile, as the app's `app.profileRenderer` returns it (the app's profile-renderer.ts). */
type RendererProfile = {
  dir: string; seconds: number; summary: string; trace?: string; traceError?: string
  processes: { pid: number; type: string; name: string; cpu: number; memoryMB: number }[]
  windows: {
    window: string; pid: number; error?: string; cpuprofile?: string
    shown?: { machine: string; thread: string }
    page?: { tabs?: { label: string; pane?: string; state: string }[]; nodes?: number; animations?: Record<string, number> }
    metrics?: Record<string, number>
    profile?: { busyPercent: number; functions: { name: string; where: string; percent: number }[]; components: { name: string; where: string; percent: number; inclusivePercent: number }[] }
  }[]
}

/** `app profile`: profile the running app's windows, through its own socket (the app's app-socket.ts). */
export async function appCommand(rt: CliRuntime, sub: string | undefined, values: { machine?: string; seconds?: string; window?: string; 'no-trace'?: boolean }) {
  if (sub !== 'profile') throw new RpcError('usage', sub ? `Unknown: ${rt.app.id} app ${sub}` : `${rt.app.id} app profile [--seconds 10]`)
  if ((await rt.resolveMachine(values.machine)).remote) throw new RpcError('usage', `${rt.app.id} app profile profiles the app on this computer`)
  const seconds = values.seconds === undefined ? 10 : Number(values.seconds)
  if (!(seconds > 0 && seconds <= 300)) throw new RpcError('usage', '--seconds is a number above 0, at most 300')
  const path = appSocketPath(rt.app, rt.dataDir)
  if (!(await isListening(path))) throw new RpcError('no_app', `${rt.app.name} isn't running here, or runs a build from before \`${rt.app.id} app\`: restart it`)
  const { peer, socket } = await connectSocket(path)
  if (!rt.json) console.error(`Profiling for ${seconds} s…`)
  let result: RendererProfile
  try {
    result = await peer.call<RendererProfile>('app.profileRenderer', { seconds, ...(values.window ? { window: values.window } : {}), trace: !values['no-trace'] })
  } finally { socket.destroy() }
  rt.print(result, () => {
    console.log(`Processes (CPU % of one core over ${result.seconds} s):`)
    table(result.processes.filter((p) => p.cpu >= 0.5 || p.type === 'Tab').map((p) => [String(p.pid), `${p.cpu}%`, `${p.memoryMB} MB`, `${p.type}: ${p.name}`]))
    for (const w of result.windows) {
      console.log(`\nWindow ${w.window} (pid ${w.pid})${w.shown ? `: thread ${w.shown.machine}/${w.shown.thread}` : ''}`)
      if (w.error) { console.log(`  Not profiled: ${w.error}`); continue }
      const tabs = w.page?.tabs ?? []
      if (tabs.length) console.log(`  Tabs: ${tabs.map((t) => `${t.label} (${t.state})`).join(', ')}`)
      const animations = Object.entries(w.page?.animations ?? {})
      if (animations.length) console.log(`  Animations: ${animations.map(([what, n]) => `${n}× ${what}`).join('; ')}`)
      const m = w.metrics
      if (m) console.log(`  Main thread busy ${m.taskPercent}% (script ${m.scriptPercent}%, layout ${m.layoutPercent}%, style ${m.stylePercent}%), ${m.layoutsPerSecond} layouts/s, ${m.nodes} nodes`)
      if (w.profile) {
        console.log(`  JS profile busy ${w.profile.busyPercent}%; top functions:`)
        for (const f of w.profile.functions.slice(0, 10)) console.log(`    ${String(f.percent).padStart(5)}%  ${f.name}  ${f.where}`)
        const components = w.profile.components.slice(0, 8)
        if (components.length) console.log('  Components (own % / inclusive %):')
        for (const c of components) console.log(`    ${String(c.percent).padStart(5)}% ${String(c.inclusivePercent).padStart(5)}%  ${c.name}  ${c.where}`)
      }
    }
    console.log(`\nSummary: ${result.summary}`)
    if (result.trace) console.log(`Trace:   ${result.trace}`)
    if (result.traceError) console.log(`No trace: ${result.traceError}`)
  })
}
