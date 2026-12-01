// Who can reach what: each kind of caller Superego tells apart, and the actions it may dispatch, by who defines them.
// The rules are the router's and the extension host's: a window (or a paired browser, through Web access) runs what's
// exposed to `ui`; a terminal and an agent's shell (`superego do` from a thread, its client saying `from`) what's
// exposed to `cli`; an outside agent (MCP) what's exposed to `outside`; an extension's `dispatch` any action on the
// daemon. Only the user gives consent: actions that record it (`consent`), and settings that do, are refused to an
// agent's shell, an outside agent and an extension. A `calls` arrow is what a caller may run; a `consents` arrow, what
// only the user may.
import {collectActions, ownerOf} from '../lib/actions.mjs'
import {emit, evaluate, evidence, files, literal, parse, props, ts, walk} from '../lib/superego.mjs'

const CALLERS = [
  {id: 'caller:window', label: 'You, in a window', exposure: 'ui', user: true, halves: ['daemon', 'window', 'app main'],
    about: 'The desktop app: what is exposed to ui, on this machine and, through it, others.'},
  {id: 'caller:browser', label: 'You, in a paired browser or phone', exposure: 'ui', user: true, halves: ['daemon', 'window'],
    about: "Web access: a paired device's window, served by one daemon and reaching other machines through its links."},
  {id: 'caller:terminal', label: 'You, in your terminal', exposure: 'cli', user: true, halves: ['daemon', 'window', 'app main'],
    about: '`superego do` from a shell of your own.'},
  {id: 'caller:agent-shell', label: "An agent's shell", exposure: 'cli', user: false, halves: ['daemon', 'window', 'app main'],
    about: "`superego do` from a thread's shell: the client says `from`, so what records consent is refused."},
  {id: 'caller:outside', label: 'An outside agent (MCP)', exposure: 'outside', user: false, halves: ['daemon', 'window', 'app main'],
    about: 'Another agent through `superego mcp`: only what is exposed to outside.'},
  {id: 'caller:extension', label: "An extension's dispatch", exposure: null, user: false, halves: ['daemon'],
    about: "A daemon half's `superego.dispatch`: any action on its daemon, but never one that records consent."},
]

const {actions} = collectActions()

// Settings that record the user's consent (`consent: true` beside a `key`): set with settings.set, only by the user.
const guarded = new Map()
for (const path of files().filter(p => /^(packages\/[^/]+\/src|extensions\/[^/]+\/src)\/.*\.tsx?$/.test(p) && !/(\/test\/|\.test\.)/.test(p))) {
  const source = parse(path)
  if (!source?.text.includes('consent')) continue
  walk(source, node => {
    if (!ts.isObjectLiteralExpression(node)) return
    const p = props(node)
    if (!p.has('key') || !p.has('consent') || p.has('run')) return
    if (literal(p.get('consent').initializer, path) !== true) return
    const key = evaluate(p.get('key').initializer, path)
    if (typeof key !== 'string') return
    const owner = ownerOf(path)
    guarded.set(owner.id, [...(guarded.get(owner.id) ?? []), key].sort())
  })
}

const entities = new Map()
const relationships = []
for (const caller of CALLERS) {
  entities.set(caller.id, {id: caller.id, kind: caller.user ? 'user' : 'agent', label: caller.label, data: {about: caller.about, exposure: caller.exposure ?? 'any (daemon)', user: caller.user}})
}

const reach = new Map()
for (const a of actions) {
  for (const caller of CALLERS) {
    if (!caller.halves.includes(a.half)) continue
    if (caller.exposure && !a.expose.includes(caller.exposure)) continue
    if (a.consent && !caller.user) continue
    const kind = a.consent ? 'consents' : 'calls'
    const key = `${kind}:${caller.id}->${a.owner.id}`
    const entry = reach.get(key) ?? {kind, from: caller.id, owner: a.owner, actions: new Set(), partial: new Set(), firstPath: a.path}
    entry.actions.add(a.id)
    if (a.consentIn) entry.partial.add(a.id)
    reach.set(key, entry)
  }
}
for (const [ownerId, keys] of guarded) {
  for (const caller of CALLERS.filter(c => c.user)) {
    const key = `consents:${caller.id}->${ownerId}`
    const owner = {id: ownerId, label: ownerId.replace(/^owner:(extension|package):/, ''), directory: ''}
    const entry = reach.get(key) ?? {kind: 'consents', from: caller.id, owner, actions: new Set(), partial: new Set()}
    entry.settings = keys
    reach.set(key, entry)
  }
}

for (const [id, entry] of reach) {
  const {owner} = entry
  if (!entities.has(owner.id)) {
    entities.set(owner.id, {
      id: owner.id, kind: owner.id.startsWith('owner:extension:') ? 'extension' : 'core', label: owner.label.replace(/^extension /, ''),
      data: {}, ...(owner.directory ? {evidence: [{kind: 'file', source: owner.directory}]} : {}),
    })
  }
  relationships.push({
    id, kind: entry.kind, from: entry.from, to: owner.id,
    data: {
      actions: [...entry.actions].sort(),
      ...(entry.partial.size && !CALLERS.find(c => c.id === entry.from).user ? {refusedForConsentSettings: [...entry.partial].sort()} : {}),
      ...(entry.settings ? {settings: entry.settings} : {}),
    },
  })
}

emit({
  schema: 'architecture/v0',
  entities: [...entities.values()],
  relationships,
  metadata: {analysis: 'Actions as lib/actions.mjs finds them; reach by exposure (ui, cli, outside), half (an extension dispatches on its daemon only), and consent (only the user). Settings with consent: true are the ones settings.set refuses an agent.'},
})
