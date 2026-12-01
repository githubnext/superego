// The daemon's JSON-RPC protocol (packages/protocol): every method a client calls and every notification the daemon
// sends, with their params and results as the source declares them, the protocol's generation and its features, and
// which of them the generation released (released.ts), which a daemon must keep answering.
import {emit, evidence, literal, parse, propName, text, ts} from '../lib/superego.mjs'

const METHODS = 'packages/protocol/src/methods.ts'
const RELEASED = 'packages/protocol/src/released.ts'

const source = parse(METHODS)
if (!source) {
  process.stderr.write(`${METHODS} is missing\n`)
  process.exit(1)
}

const typeAlias = name => source.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === name)
const constant = (file, name) => {
  for (const s of file?.statements ?? []) {
    if (!ts.isVariableStatement(s)) continue
    for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) return d
  }
}

// What generation 2 released, by name: { methods, notifications, features }.
const releasedFile = parse(RELEASED)
const released = (() => {
  const d = constant(releasedFile, 'RELEASED')
  let init = d?.initializer
  while (init && !ts.isObjectLiteralExpression(init)) init = init.expression
  const out = {methods: new Set(), notifications: new Set(), features: new Set()}
  for (const p of init?.properties ?? []) {
    const key = propName(p.name)
    if (key in out && ts.isPropertyAssignment(p)) {
      let value = p.initializer
      while (value && !ts.isArrayLiteralExpression(value)) value = value.expression
      for (const item of literal(value, RELEASED) ?? []) out[key].add(item)
    }
  }
  return out
})()

const entities = []
const relationships = []
const contains = (from, to) => relationships.push({id: `contains:${from}->${to}`, kind: 'contains', from, to})

const version = constant(source, 'PROTOCOL_VERSION')
if (version) {
  entities.push({
    id: 'rpc:PROTOCOL_VERSION', kind: 'export', label: 'PROTOCOL_VERSION',
    data: {signature: `const PROTOCOL_VERSION = ${text(version.initializer)}`, contract: {declaration: 'constant', term: 'protocol-generation', visibility: 'public'}},
    evidence: evidence(METHODS, version),
  })
}

function members(alias, group, label, direction, describe) {
  const node = typeAlias(alias)
  if (!node || !ts.isTypeLiteralNode(node.type)) throw new Error(`${alias} isn't a type literal in ${METHODS}`)
  const groupId = `rpc:${group}`
  entities.push({id: groupId, kind: 'type', label, data: {signature: `type ${alias}`, direction, contract: {declaration: 'type', term: 'rpc-table', visibility: 'public'}}, evidence: evidence(METHODS, node)})
  for (const member of node.type.members) {
    const name = propName(member.name)
    if (!name || !member.type) continue
    const id = `rpc:${group}:${name}`
    const {signature, contract, ...facts} = describe(name, member.type)
    entities.push({id, kind: 'member', label: name, data: {signature, direction, ...facts, contract: {visibility: 'public', ...contract}}, evidence: evidence(METHODS, member)})
    contains(groupId, id)
  }
}

const field = (literalType, key) => literalType.members.find(m => propName(m.name) === key)?.type

const call = (params, returns) => ({
  parameters: [{name: 'params', type: {text: params}, optional: false, variadic: false, passing: 'value'}],
  returns: {text: returns},
})

members('Methods', 'method', 'Methods', 'request', (name, type) => {
  const params = ts.isTypeLiteralNode(type) ? field(type, 'params') : undefined
  const result = ts.isTypeLiteralNode(type) ? field(type, 'result') : undefined
  const p = params ? text(params) : 'never', r = result ? text(result) : 'void'
  return {
    signature: `${name}(params: ${p}): ${r}`,
    released: released.methods.has(name),
    contract: {declaration: 'method', term: 'rpc-method', signatures: [call(p, r)]},
  }
})

members('Notifications', 'notification', 'Notifications', 'notification', (name, type) => ({
  signature: `${name}(params: ${text(type)})`,
  released: released.notifications.has(name),
  contract: {declaration: 'event', term: 'rpc-notification', signatures: [call(text(type), 'void')]},
}))

const features = constant(source, 'FEATURES')
if (features) {
  entities.push({id: 'rpc:features', kind: 'type', label: 'Features', data: {signature: 'type Feature = (typeof FEATURES)[number]', direction: 'feature', contract: {declaration: 'type', term: 'feature-list', visibility: 'public'}}, evidence: evidence(METHODS, features)})
  let list = features.initializer
  while (list && !ts.isArrayLiteralExpression(list)) list = list.expression
  for (const element of list?.elements ?? []) {
    const name = literal(element, METHODS)
    if (typeof name !== 'string') continue
    const id = `rpc:feature:${name}`
    entities.push({id, kind: 'member', label: name, data: {signature: `'${name}'`, direction: 'feature', released: released.features.has(name), contract: {declaration: 'constant', term: 'feature', visibility: 'public'}}, evidence: evidence(METHODS, element)})
    contains('rpc:features', id)
  }
}

emit({
  schema: 'api/v0',
  entities,
  relationships,
  metadata: {analysis: 'packages/protocol/src/methods.ts: the Methods and Notifications type literals, FEATURES and PROTOCOL_VERSION; released.ts: what the generation released. Types are as declared, not expanded.'},
})
