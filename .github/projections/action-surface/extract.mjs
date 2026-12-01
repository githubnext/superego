// Superego's actions: everything a window, the command line (`superego do`) or an outside agent can dispatch, by who
// defines it (the daemon, the app, an extension) and in which half, with who may call it (`expose`: ui, cli, outside),
// whether it records the user's consent, and which of its params hold secrets.
import {collectActions} from '../lib/actions.mjs'
import {emit, evidence} from '../lib/superego.mjs'

const {actions, unresolved} = collectActions()
const entities = new Map()
const relationships = []
for (const a of actions) {
  const flags = [a.consent && 'consent', a.consentIn && 'consent for some params', a.secret.length && `secret: ${a.secret.join(', ')}`, a.thread && 'on a thread'].filter(Boolean)
  const entityId = `action:${a.id}@${a.half}`
  if (!entities.has(a.owner.id)) {
    entities.set(a.owner.id, {
      id: a.owner.id, kind: 'type', label: a.owner.label,
      data: {signature: a.owner.label, contract: {declaration: 'module', term: 'action-owner', visibility: 'public'}},
      evidence: [{kind: 'file', source: a.owner.directory}],
    })
  }
  entities.set(entityId, {
    id: entityId, kind: 'member', label: a.id,
    ...(a.inferred ? {confidence: 'inferred'} : {}),
    data: {
      signature: `${a.id} → ${a.expose.length ? a.expose.join(' · ') : a.inferred ? a.exposeSource : 'nobody'}${flags.length ? `  [${flags.join('; ')}]` : ''}`,
      title: a.title, expose: a.expose, consent: a.consent, consentIn: a.consentIn, secret: a.secret, half: a.half,
      outside: a.expose.includes('outside'), keys: a.keys, params: a.params,
      contract: {declaration: 'method', term: `${a.half} action`, visibility: 'public'},
    },
    evidence: evidence(a.path, a.node),
  })
  relationships.push({id: `defines:${a.owner.id}->${entityId}`, kind: 'contains', from: a.owner.id, to: entityId})
}
if (unresolved.length) process.stderr.write(`Action ids not told from the source:\n  ${unresolved.join('\n  ')}\n`)

emit({
  schema: 'api/v0',
  entities: [...entities.values()],
  relationships,
  metadata: {analysis: 'Object literals with id, title and run in packages/*/src, extensions/*/src and app/src (tests left out); string constants resolved through relative imports. expose defaults to ["ui"] as defineAction has it.'},
})
