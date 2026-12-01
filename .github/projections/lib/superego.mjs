// Shared by this repository's Projections extractors: the request, the examined revision's files, and a TypeScript
// parser (syntax only, from .github/projections/lib/node_modules) with a small evaluator for the string constants
// Superego names its methods, actions and extensions with.
import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join, normalize} from 'node:path'
import {fileURLToPath} from 'node:url'

export const request = JSON.parse(readFileSync(0, 'utf8'))
export const root = join(request.repository.root, request.repository.project ?? '')

/** The TypeScript compiler, installed beside the extractors (`npm ci` in .github/projections/lib). */
export const ts = (() => {
  const here = join(dirname(fileURLToPath(import.meta.url)), 'package.json')
  const checkout = request.repository.checkout && join(request.repository.checkout, request.repository.project ?? '', '.github/projections/lib/package.json')
  for (const from of [checkout, here].filter(Boolean)) {
    try {
      return createRequire(from)('typescript')
    } catch {}
  }
  process.stderr.write('typescript is not installed for the extractors: run `npm ci` in .github/projections/lib\n')
  process.exit(1)
})()

export const exists = path => existsSync(join(root, path))
export const read = path => readFileSync(join(root, path), 'utf8')
export const readJson = path => JSON.parse(read(path))

const SKIP = new Set(['node_modules', '.git', 'dist', 'out', '.types'])
/** The revision's files, as Git lists them (the working tree's ignored files left out), under `prefix`. */
export function files(prefix = '') {
  let listed
  try {
    listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', prefix || '.'], {cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore']})
      .split('\n')
      .filter(Boolean)
  } catch {
    listed = []
    const walk = dir => {
      for (const entry of readdirSync(join(root, dir), {withFileTypes: true})) {
        if (SKIP.has(entry.name)) continue
        const path = dir ? `${dir}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(path)
        else if (entry.isFile()) listed.push(path)
      }
    }
    if (exists(prefix)) walk(prefix)
  }
  return listed.filter(path => existsSync(join(root, path))).sort()
}

const parsed = new Map()
/** A file's syntax tree, or undefined when the revision doesn't have it. */
export function parse(path) {
  if (!parsed.has(path)) {
    parsed.set(path, exists(path) ? ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS) : undefined)
  }
  return parsed.get(path)
}

export function walk(node, visit) {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

export const propName = name =>
  name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) ? name.text : undefined

/** An object literal's properties by name (shorthand and spreads left out). */
export function props(object) {
  const out = new Map()
  for (const p of object.properties) {
    const name = propName(p.name)
    if (name !== undefined) out.set(name, p)
  }
  return out
}

const printer = ts.createPrinter({removeComments: true, omitTrailingSemicolon: true})
/** Source text with its whitespace and comments collapsed, so reformatting isn't a change. */
export const text = node => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, ' ').trim()

function unwrap(node) {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression?.(node) || ts.isParenthesizedExpression(node) || ts.isTypeAssertionExpression?.(node))) node = node.expression
  return node
}

// String constants: a file's top-level `const NAME = '…'` (and templates of them), and the ones it imports from files
// of its own, so `id: ANSWER` and `${NAME}.open` resolve.
// Workspace packages by name, so `import { X } from '@superego/protocol'` resolves to its source.
let workspace
function workspaceFile(specifier) {
  if (!workspace) {
    workspace = new Map()
    for (const manifest of files().filter(p => /^(packages|extensions)\/[^/]+\/package\.json$|^app\/package\.json$/.test(p))) {
      try {
        const pkg = readJson(manifest)
        if (pkg.name) workspace.set(pkg.name, {dir: dirname(manifest), exports: pkg.exports ?? {}})
      } catch {}
    }
  }
  const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
  const pkg = workspace.get(name)
  if (!pkg) return undefined
  const sub = `.${specifier.slice(name.length)}`
  const target = typeof pkg.exports === 'string' ? (sub === '.' ? pkg.exports : undefined) : pkg.exports[sub]
  const file = typeof target === 'string' ? target : target?.import ?? target?.default
  return file ? normalize(join(pkg.dir, file)) : undefined
}

const scopes = new Map()
function scopeOf(path) {
  if (scopes.has(path)) return scopes.get(path)
  const scope = new Map()
  scopes.set(path, scope)
  for (const statement of parse(path)?.statements ?? []) {
    const from = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? (statement.moduleSpecifier.text.startsWith('.') ? normalize(join(dirname(path), statement.moduleSpecifier.text)).replace(/\.js$/, '.ts') : workspaceFile(statement.moduleSpecifier.text))
      : undefined
    if (from && ts.isExportDeclaration(statement)) {
      if (!statement.exportClause) (scope.stars ??= []).push(from)
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) scope.set(element.name.text, {path: from, name: (element.propertyName ?? element.name).text, imported: true})
      }
    }
    if (from && ts.isImportDeclaration(statement)) {
      const target = from
      const bindings = statement.importClause?.namedBindings
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const imported = (element.propertyName ?? element.name).text
          scope.set(element.name.text, {path: target, name: imported, imported: true})
        }
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) scope.set(declaration.name.text, {path, node: declaration.initializer})
      }
    }
    if (ts.isFunctionDeclaration(statement) && statement.name) scope.set(statement.name.text, {path, node: statement})
  }
  return scope
}

/** Where a name in a file is declared: its initializer and the file it's in, following relative imports. */
function declared(path, name, depth = 0) {
  if (depth > 8) return undefined
  const scope = scopeOf(path)
  const entry = scope.get(name)
  if (entry) return entry.imported ? declared(entry.path, entry.name, depth + 1) : entry
  for (const star of scope.stars ?? []) {
    const found = declared(star, name, depth + 1)
    if (found) return found
  }
  return undefined
}

/** Where an identifier in a file is declared, following relative imports: `{ node, path }`. */
export const resolve = (node, path) => (ts.isIdentifier(unwrap(node)) ? declared(path, unwrap(node).text) : {node, path})

/** What a function returns, when it says so in one place: an arrow's expression, else its last `return`. */
function returned(fn) {
  if (!fn.body) return undefined
  if (!ts.isBlock(fn.body)) return fn.body
  let last
  for (const statement of fn.body.statements) if (ts.isReturnStatement(statement) && statement.expression) last = statement.expression
  return last
}

/** A string an expression always is, or undefined when it can't be told from the source. */
export function evaluate(node, path, depth = 0) {
  node = unwrap(node)
  if (!node || depth > 8) return undefined
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text
    for (const span of node.templateSpans) {
      const part = evaluate(span.expression, path, depth + 1)
      if (typeof part !== 'string') return undefined
      out += part + span.literal.text
    }
    return out
  }
  if (ts.isIdentifier(node)) {
    const found = declared(path, node.text)
    return found ? evaluate(found.node, found.path, depth + 1) : undefined
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const found = declared(path, node.expression.text)
    const object = found && unwrap(found.node)
    if (object && ts.isObjectLiteralExpression(object)) {
      const p = props(object).get(node.name.text)
      if (p && ts.isPropertyAssignment(p)) return evaluate(p.initializer, found.path, depth + 1)
    }
  }
  return undefined
}

/** An identifier's object literal (`about`, imported or not), with the file it's in. */
export function objectOf(node, path) {
  node = unwrap(node)
  if (ts.isObjectLiteralExpression(node)) return {object: node, path}
  if (ts.isIdentifier(node)) {
    const found = declared(path, node.text)
    const object = found && unwrap(found.node)
    if (object && ts.isObjectLiteralExpression(object)) return {object, path: found.path}
  }
  return undefined
}

/** A literal's JSON value (strings, numbers, booleans, arrays and objects of them), or undefined. */
export function literal(node, path) {
  node = unwrap(node)
  if (!node) return undefined
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (ts.isArrayLiteralExpression(node)) {
    const items = node.elements.map(element => literal(element, path))
    return items.every(item => item !== undefined) ? items : undefined
  }
  if (ts.isObjectLiteralExpression(node)) {
    const out = {}
    for (const p of node.properties) {
      if (!ts.isPropertyAssignment(p)) return undefined
      const key = ts.isComputedPropertyName(p.name) ? evaluate(p.name.expression, path) : propName(p.name)
      const value = literal(p.initializer, path)
      if (key === undefined || value === undefined) return undefined
      out[key] = value
    }
    return out
  }
  return evaluate(node, path)
}

export const location = node => {
  const source = node.getSourceFile()
  const {line, character} = source.getLineAndCharacterOfPosition(node.getStart(source))
  return {line: line + 1, column: character + 1}
}

export const evidence = (path, node) => [{kind: 'file', source: path, ...(node ? {location: location(node)} : {})}]

/** Writes the extraction, entities and relationships sorted by ID; fails on a relationship to a missing entity. */
export function emit({schema = 'graph/v0', entities, relationships = [], metadata}) {
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const ids = new Set(entities.map(e => e.id))
  if (ids.size !== entities.length) throw new Error('duplicate entity IDs')
  for (const r of relationships) {
    if (!ids.has(r.from) || !ids.has(r.to)) throw new Error(`relationship ${r.id} names a missing entity`)
  }
  process.stdout.write(JSON.stringify({protocolVersion: 0, schema, ...(metadata ? {metadata} : {}), entities: [...entities].sort(byId), relationships: [...relationships].sort(byId)}))
}

/**
 * Text a string expression builds, as the agent or user reads it: literals, templates and `+` joined, constants
 * resolved; what can't be told from the source (a number computed at runtime) kept as `${…}`.
 */
export function textOf(node, path, depth = 0) {
  node = unwrap(node)
  if (!node) return ''
  if (depth > 12) return `\${${text(node)}}`
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text
    for (const span of node.templateSpans) {
      const part = evaluate(span.expression, path)
      out += (typeof part === 'string' ? part : `\${${text(span.expression)}}`) + span.literal.text
    }
    return out
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return textOf(node.left, path, depth + 1) + textOf(node.right, path, depth + 1)
  }
  if (ts.isIdentifier(node)) {
    const found = declared(path, node.text)
    if (found) return textOf(found.node, found.path, depth + 1)
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) {
    const body = returned(node)
    if (body) return textOf(body, path, depth + 1)
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'join') {
    const list = resolve(node.expression.expression, path)
    const array = list && unwrap(list.node)
    const separator = node.arguments[0] ? evaluate(node.arguments[0], path) : ','
    if (array && ts.isArrayLiteralExpression(array) && typeof separator === 'string' && array.elements.every(e => !ts.isSpreadElement(e))) {
      return array.elements.map(e => textOf(e, list.path, depth + 1)).join(separator)
    }
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const found = declared(path, node.expression.text)
    const fn = found && (ts.isFunctionDeclaration(found.node) || ts.isArrowFunction(unwrap(found.node)) || ts.isFunctionExpression(unwrap(found.node))) ? unwrap(found.node) : undefined
    const body = fn && returned(fn)
    if (body && (ts.isTemplateExpression(unwrap(body)) || ts.isStringLiteralLike(unwrap(body)) || ts.isBinaryExpression(unwrap(body)))) return textOf(body, found.path, depth + 1)
  }
  return `\${${text(node)}}`
}

/** Whether `textOf` could tell all of it from the source. */
export const isStatic = (node, path) => !textOf(node, path).includes('${')

/** Calls on the `superego` an extension's `setup(superego)` gets: `superego.threads.notice(…)` as `threads.notice`. */
export function superegoCalls(source) {
  const calls = []
  walk(source, node => {
    if (!ts.isCallExpression(node)) return
    const names = []
    let callee = node.expression
    while (ts.isPropertyAccessExpression(callee)) {
      names.unshift(callee.name.text)
      callee = callee.expression
    }
    if (ts.isIdentifier(callee) && callee.text === 'superego' && names.length) calls.push({path: names.join('.'), node})
  })
  return calls
}

/** Names a file imports, by module: `{ '@superego/app/ui': Set(['usePaneMention', …]) }`. */
export function importsOf(source) {
  const out = new Map()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    const names = out.get(statement.moduleSpecifier.text) ?? new Set()
    for (const element of bindings.elements) names.add((element.propertyName ?? element.name).text)
    out.set(statement.moduleSpecifier.text, names)
  }
  return out
}

/** The bundled extensions' directories (extensions/<name> with a package.json). */
export const extensionDirs = () =>
  [...new Set(files('extensions').map(p => /^extensions\/([^/]+)\/package\.json$/.exec(p)?.[1]).filter(Boolean))].sort().map(d => `extensions/${d}`)

/** An extension's source files, tests left out. */
export const sourcesOf = dir => files(`${dir}/src`).filter(p => /\.tsx?$/.test(p) && !/(\.test\.|\.d\.ts$)/.test(p))

/** An extension's `about` (the object literal that `satisfies ExtensionAbout`), as `{ object, path, get(key) }`. */
export function aboutOf(dir) {
  for (const path of sourcesOf(dir)) {
    const source = parse(path)
    if (!source?.text.includes('ExtensionAbout')) continue
    let found
    walk(source, node => {
      if (found) return
      if (ts.isSatisfiesExpression?.(node) && /ExtensionAbout/.test(node.type.getText(source)) && ts.isObjectLiteralExpression(node.expression)) found = {object: node.expression, path}
      if (ts.isVariableDeclaration(node) && node.type && /^ExtensionAbout$/.test(node.type.getText(source)) && node.initializer) found = objectOf(node.initializer, path)
    })
    if (found) {
      const p = props(found.object)
      return {...found, keys: [...p.keys()], get: key => (p.get(key) && ts.isPropertyAssignment(p.get(key)) ? literal(p.get(key).initializer, found.path) : undefined), node: key => p.get(key)}
    }
  }
}

/** The extension's name: its `about.name`, else its directory's. */
export const extensionName = dir => aboutOf(dir)?.get('name') ?? dir.split('/').pop()
