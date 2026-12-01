// Is each extension's declared extension API honest? The changelog above EXTENSION_API (packages/protocol/src/
// contract.ts) says, version by version, which seams the API added (`threads.notice`, `useTabGlyph`, `pane(kind, {
// defaultWidth })`…). An extension declares the range it needs (`about.api`, `^5.28`); a host it doesn't satisfy refuses
// it, and a host that does but lacks a seam it calls breaks at run time. This finds the seams each extension uses (its
// calls on `superego`, the names it imports, the `about` keys it sets) and the version each came in, and draws an
// arrow from the extension to each seam newer than 5.0, marked `beyond-declared` where the seam is newer than the
// extension's declared minimum. Seams are matched by name, so this is inferred, not checked by the compiler.
import {aboutOf, emit, extensionDirs, importsOf, parse, sourcesOf, superegoCalls, ts, walk} from '../lib/superego.mjs'

const CONTRACT = 'packages/protocol/src/contract.ts'
const source = parse(CONTRACT)
const statement = source.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(source) === 'EXTENSION_API'))
if (!statement) {
  process.stderr.write(`EXTENSION_API not found in ${CONTRACT}\n`)
  process.exit(1)
}
const current = statement.declarationList.declarations[0].initializer.text
// The JSDoc above it: entries "N.M: …" running on to the next.
const comments = (ts.getLeadingCommentRanges(source.text, statement.getFullStart()) ?? []).map(r => source.text.slice(r.pos, r.end)).join('\n')
const prose = comments.split('\n').map(line => line.replace(/^\s*\/?\*+\/?\s?/, '')).join('\n')
const entries = []
for (const m of prose.matchAll(/(?:^|\n)(\d+)\.(\d+): ([\s\S]*?)(?=\n\d+\.\d+: |$)/g)) entries.push({major: +m[1], minor: +m[2], text: m[3].replace(/\s+/g, ' ').trim()})

// What each entry added, read from how the changelog says it (anything else it mentions is context, not new):
//   the daemon half's `x(…)`, the UI half's `x`     → a call on superego, `x`
//   `X`, `Y` and `Z` from 'superego…' (or from both), the kit's `X`  → an import, `X`
//   `A`'s `b` (and `c`)                           → an option `b` of a call, a component's prop or an `about` key
//   the `x` slot (the `x` and `y` slots)           → a slot, `slot:x`
//   `superego.p(kind, { o })` after "a … kind's `o`" → an option of a call
const introduced = new Map()
const add = (seam, version, how, entry) => { if (!introduced.has(seam)) introduced.set(seam, {version, how, entry}) }
const pathOf = token => /^(?:superego\.)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/.exec(token)?.[1]
for (const entry of entries) {
  const version = `${entry.major}.${entry.minor}`
  const added = entry.text.split(/\bGone\b|\bChanged within\b/)[0]
  for (const m of added.matchAll(/(?:daemon|UI) half's `([^`]+)`/g)) {
    // `tool(name, view, { group })`: an option added to a call that was there before; `loginEnv()`: a new call.
    const options = [...m[1].matchAll(/\{([^}]*)\}/g)].flatMap(o => o[1].split(/[,\s]+/).map(n => n.replace(/[?:].*$/, '')).filter(n => /^[a-z]\w+$/.test(n)))
    if (options.length && !/^[\w.]+\(\{/.test(m[1])) for (const o of options) add(`call:${pathOf(m[1])}{${o}}`, version, 'option', entry.text)
    else add(`call:${pathOf(m[1])}`, version, 'call', entry.text)
  }
  for (const m of added.matchAll(/((?:`[^`]+`(?:, | and |,? and ))*`[^`]+`) from (?:'superego[^']*'|both)/g)) {
    for (const t of m[1].matchAll(/`([^`]+)`/g)) add(`import:${pathOf(t[1])}`, version, 'import', entry.text)
  }
  for (const m of added.matchAll(/the kit's `([^`]+)`/g)) add(`import:${pathOf(m[1])}`, version, 'import', entry.text)
  for (const m of added.matchAll(/the ((?:`[^`]+`(?: and |, ))*`[^`]+`) slots?/g)) {
    for (const t of m[1].matchAll(/`([^`]+)`/g)) add(`slot:${t[1]}`, version, 'slot', entry.text)
  }
  for (const m of added.matchAll(/`([^`]+)`'s ((?:`[^`]+`(?: \([^)]*\))?(?:,? and |, ))*`[^`]+`)/g)) {
    const owner = pathOf(m[1])
    for (const t of m[2].matchAll(/`([^`]+)`/g)) {
      const option = pathOf(t[1])
      if (!owner || !option) continue
      const seam = owner === 'ExtensionAbout' ? `about.${option}` : /^[A-Z]/.test(owner) ? `import:${owner}{${option}}` : `call:${owner}{${option}}`
      add(seam, version, owner === 'ExtensionAbout' ? 'about' : 'option', entry.text)
    }
  }
  for (const m of added.matchAll(/kind's `(\w+)` \(`(?:superego\.)?([\w.]+)\([^`]*\{ ?\1 ?\}\)`\)/g)) add(`call:${m[2]}{${m[1]}}`, version, 'option', entry.text)
}

// The API's own types say it too: a member of DaemonApi or UiApi whose doc opens "(API ^5.N)" came in 5.N, and
// "`opt` (API ^5.N)" in a member's doc is an option of it that did. These win over the changelog's wording.
for (const [file, type] of [['packages/daemon/src/extension.ts', 'DaemonApi'], ['packages/app/src/renderer/extension-api.ts', 'UiApi']]) {
  const api = parse(file)
  const alias = api?.statements.find(st => ts.isTypeAliasDeclaration(st) && st.name.text === type)
  if (!alias || !ts.isTypeLiteralNode(alias.type)) continue
  const visit = (members, prefix) => {
    for (const member of members) {
      const name = member.name && (ts.isIdentifier(member.name) ? member.name.text : undefined)
      if (!name) continue
      const path = prefix ? `${prefix}.${name}` : name
      const doc = (ts.getLeadingCommentRanges(api.text, member.getFullStart()) ?? []).map(r => api.text.slice(r.pos, r.end)).join(' ').replace(/\s*\*\s*/g, ' ')
      const whole = /^\s*\/?\s*\(API \^(\d+)\.(\d+)/.exec(doc)
      if (whole) introduced.set(`call:${path}`, {version: `${whole[1]}.${whole[2]}`, how: 'call', entry: `${type}.${path}: ${doc.trim().replace(/^\/\s*/, '').slice(0, 300)}`})
      for (const o of doc.matchAll(/`(?:options\.)?(\w+)` \(API \^(\d+)\.(\d+)/g)) {
        introduced.set(`call:${path}{${o[1]}}`, {version: `${o[2]}.${o[3]}`, how: 'option', entry: `${type}.${path}: ${doc.trim().replace(/^\/\s*/, '').slice(0, 300)}`})
      }
      if (ts.isPropertySignature(member) && member.type && ts.isTypeLiteralNode(member.type)) visit(member.type.members, path)
    }
  }
  visit(alias.type.members, '')
}

const versionOf = v => v.split('.').map(Number)
const later = (a, b) => a[0] - b[0] || a[1] - b[1]
const [majorNow] = versionOf(current)
const minimumOf = range => {
  const m = /^[\^~>=]*\s*(\d+)(?:\.(\d+))?/.exec(range ?? '')
  return m ? [+m[1], +(m[2] ?? 0)] : [0, 0]
}

const entities = []
const relationships = []
const usedSeams = new Map()
for (const dir of extensionDirs()) {
  const about = aboutOf(dir)
  const name = about?.get('name') ?? dir.split('/').pop()
  const declared = about?.get('api')
  const minimum = minimumOf(declared)
  const uses = new Map()
  const note = (seam, path, node) => {
    const info = introduced.get(seam)
    if (!info || versionOf(info.version)[0] !== majorNow || versionOf(info.version)[1] === 0) return
    if (!uses.has(seam)) uses.set(seam, {path, line: node ? node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1 : undefined})
  }
  for (const path of sourcesOf(dir)) {
    const file = parse(path)
    if (!file) continue
    const imported = new Set([...importsOf(file)].filter(([m]) => /^(@superego\/|superego)/.test(m)).flatMap(([, names]) => [...names]))
    walk(file, node => {
      // A component's props: <HeaderChip menu=…>.
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
        for (const attribute of node.attributes.properties) if (ts.isJsxAttribute(attribute)) note(`import:${node.tagName.text}{${attribute.name.getText(file)}}`, path, attribute)
      }
      // An imported function's options: spawnGroup(…, { outlive }).
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && imported.has(node.expression.text)) {
        for (const arg of node.arguments) if (ts.isObjectLiteralExpression(arg)) for (const p of arg.properties) if (p.name && ts.isIdentifier(p.name)) note(`import:${node.expression.text}{${p.name.text}}`, path, p)
      }
    })
    for (const {path: call, node} of superegoCalls(file)) {
      if (call === 'slot' && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) note(`slot:${node.arguments[0].text}`, path, node)
      for (let parts = call.split('.'); parts.length; parts.pop()) note(`call:${parts.join('.')}`, path, node)
      // Options a version added to an older seam: a property of an object literal passed to it.
      for (const arg of node.arguments) {
        if (ts.isObjectLiteralExpression(arg)) for (const p of arg.properties) if (p.name && ts.isIdentifier(p.name)) note(`call:${call}{${p.name.text}}`, path, p)
      }
    }
    for (const [module, names] of importsOf(file)) {
      if (!/^(@superego\/|superego)/.test(module)) continue
      for (const name of names) note(`import:${name}`, path)
    }
  }
  for (const key of about?.keys ?? []) note(`about.${key}`, about.path, about.node(key))

  let needs = [majorNow, 0]
  for (const seam of uses.keys()) {
    const info = introduced.get(seam)
    if (info.how !== 'about' && later(versionOf(info.version), needs) > 0) needs = versionOf(info.version)
  }
  const honest = later(needs, minimum) <= 0
  const id = `extension:${name}`
  entities.push({
    id, kind: 'extension', label: name, confidence: 'inferred',
    data: {version: declared ?? 'any', declared: declared ?? null, needs: `^${needs.join('.')}`, honest},
    evidence: [{kind: 'file', source: about?.path ?? dir}],
  })
  for (const [seam, at] of uses) {
    const info = introduced.get(seam)
    usedSeams.set(seam, info)
    const beyond = later(versionOf(info.version), minimum) > 0
    relationships.push({
      id: `${beyond ? 'beyond-declared' : 'uses'}:${id}->seam:${seam}`,
      kind: info.how === 'about' ? (beyond ? 'sets-newer-about-key' : 'sets') : beyond ? 'beyond-declared' : 'uses',
      from: id, to: `seam:${seam}`,
      evidence: [{kind: 'file', source: at.path, ...(at.line ? {location: {line: at.line, column: 1}} : {})}],
    })
  }
}
for (const [seam, info] of usedSeams) {
  entities.push({
    id: `seam:${seam}`, kind: {about: 'about key', option: 'option', import: 'export', slot: 'slot', call: 'seam'}[info.how],
    label: seam.replace(/^(call|import):/, '').replace(/\{(\w+)\}$/, ' { $1 }'),
    data: {version: info.version, since: info.version, change: info.entry.length > 400 ? `${info.entry.slice(0, 400)}…` : info.entry},
    evidence: [{kind: 'file', source: CONTRACT}],
  })
}

emit({
  entities,
  relationships,
  metadata: {analysis: `Seams from the EXTENSION_API changelog (${entries.length} entries, API ${current}); an extension's calls on superego, imports from @superego/* and about keys, matched by name. Only seams added within the current major after .0 are drawn.`},
})
