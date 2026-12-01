// How the window is put together: the places an extension's UI half can put things, and what each extension puts
// there. Slots (BehaviourSlot: places whose occupants decide, drawn by the host's components with <Slot name=…>) and
// the layout's places (sidebar, rail, header, beside, pane…: where views go, as the user's layout.json says), with the
// views, pane kinds, tool-call rows and code blocks each extension draws. Arrows run from an extension to what it
// contributes, and on to where that is drawn.
import {aboutOf, emit, evaluate, evidence, extensionDirs, files, literal, parse, props, sourcesOf, superegoCalls, ts, walk} from '../lib/superego.mjs'

const API = 'packages/app/src/renderer/extension-api.ts'
const LAYOUT = 'packages/app/src/shared/layout.ts'
const entities = new Map()
const relationships = new Map()
const entity = (id, kind, label, data = {}, ev) => { if (!entities.has(id)) entities.set(id, {id, kind, label, data, ...(ev ? {evidence: ev} : {})}); return id }
const relate = (kind, from, to, data) => { const id = `${kind}:${from}->${to}`; if (!relationships.has(id)) relationships.set(id, {id, kind, from, to, ...(data ? {data} : {})}) }
const doc = (file, node) => (ts.getLeadingCommentRanges(file.text, node.getFullStart()) ?? []).map(r => file.text.slice(r.pos, r.end)).join(' ')
  .replace(/\/\*\*?|\*\/|^\s*\*\s?/gm, ' ').replace(/\s+/g, ' ').trim()

// Slots, with what the host says of each.
const api = parse(API)
const behaviour = api?.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === 'BehaviourSlot')
for (const member of behaviour && ts.isUnionTypeNode(behaviour.type) ? behaviour.type.types : []) {
  if (!ts.isLiteralTypeNode(member) || !ts.isStringLiteral(member.literal)) continue
  entity(`slot:${member.literal.text}`, 'slot', member.literal.text, {about: doc(api, member)}, evidence(API, member))
}
// The layout's places.
const layout = parse(LAYOUT)
let places = []
walk(layout ?? ts.createSourceFile('x', '', ts.ScriptTarget.Latest), node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(layout) === 'PLACES' && node.initializer) places = literal(node.initializer, LAYOUT) ?? []
})
for (const place of places) entity(`place:${place}`, 'place', place, {}, evidence(LAYOUT))

// Who draws each slot: <Slot name="…"> in the app's components and in extensions (the Threads sidebar draws some).
const hosts = files().filter(p => /^(packages\/app\/src\/renderer|extensions\/[^/]+\/src)\/.*\.tsx$/.test(p) && !/(\/test\/|\.test\.)/.test(p))
for (const path of hosts) {
  const file = parse(path)
  if (!file?.text.includes('<Slot')) continue
  walk(file, node => {
    if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) || node.tagName.getText(file) !== 'Slot') return
    const name = node.attributes.properties.find(a => ts.isJsxAttribute(a) && a.name.getText(file) === 'name')
    const value = name?.initializer && ts.isStringLiteral(name.initializer) ? name.initializer.text : undefined
    if (!value || !entities.has(`slot:${value}`)) return
    const label = path.startsWith('extensions/') ? `${path.split('/')[1]} · ${path.split('/').pop().replace(/\.tsx$/, '')}` : path.split('/').pop().replace(/\.tsx$/, '')
    const surface = entity(`surface:${path}`, 'surface', label, {file: path}, evidence(path))
    relate('drawn-in', `slot:${value}`, surface)
  })
}

const arg = (call, i, path) => (call.arguments[i] ? evaluate(call.arguments[i], path) : undefined)
const options = (call, i) => (call.arguments[i] && ts.isObjectLiteralExpression(call.arguments[i]) ? props(call.arguments[i]) : new Map())
const value = (p, key, path) => (p.get(key) && ts.isPropertyAssignment(p.get(key)) ? literal(p.get(key).initializer, path) : undefined)

for (const dir of extensionDirs()) {
  const name = aboutOf(dir)?.get('name') ?? dir.split('/').pop()
  const ext = `extension:${name}`
  const contributions = []
  for (const path of sourcesOf(dir)) {
    const file = parse(path)
    if (!file) continue
    for (const {path: call, node} of superegoCalls(file)) {
      if (call === 'slot') {
        const slot = arg(node, 0, path)
        if (slot && entities.has(`slot:${slot}`)) contributions.push(() => relate('fills', ext, `slot:${slot}`))
      } else if (call === 'view') {
        const id = arg(node, 0, path)
        if (!id) continue
        const p = options(node, 1)
        const fits = value(p, 'fits', path) ?? []
        const preferred = value(p, 'default', path)
        contributions.push(() => {
          entity(`view:${id}`, 'view', id, {title: value(p, 'title', path) ?? null, context: value(p, 'context', path) ?? null, fits, default: preferred ?? null}, evidence(path, node))
          relate('offers', ext, `view:${id}`)
          for (const place of fits) if (entities.has(`place:${place}`)) relate(place === preferred ? 'placed-in' : 'fits', `view:${id}`, `place:${place}`)
        })
      } else if (call === 'pane') {
        const kind = arg(node, 0, path)
        if (!kind) continue
        contributions.push(() => {
          entity(`pane:${kind}`, 'pane kind', kind, {title: value(options(node, 1), 'title', path) ?? null}, evidence(path, node))
          relate('draws', ext, `pane:${kind}`)
          if (entities.has('place:pane')) relate('opens-in', `pane:${kind}`, 'place:pane')
        })
      } else if (call === 'tool') {
        const tool = arg(node, 0, path)
        if (!tool) continue
        contributions.push(() => { entity(`tool-row:${tool}`, 'tool row', tool, {}, evidence(path, node)); relate('draws', ext, `tool-row:${tool}`) })
      } else if (call === 'codeBlock') {
        const languages = literal(node.arguments[0], path)
        for (const language of [languages].flat().filter(l => typeof l === 'string')) {
          contributions.push(() => { entity(`code-block:${language}`, 'code block', `\`\`\`${language}`, {}, evidence(path, node)); relate('draws', ext, `code-block:${language}`) })
        }
      }
    }
  }
  if (!contributions.length) continue
  entity(ext, 'extension', name, {}, [{kind: 'file', source: dir}])
  for (const contribute of contributions) contribute()
}

emit({
  entities: [...entities.values()],
  relationships: [...relationships.values()],
  metadata: {analysis: `BehaviourSlot (${API}) and PLACES (${LAYOUT}); <Slot name> in the app's and extensions' components; superego.slot, view, pane, tool and codeBlock in extensions' sources.`},
})
