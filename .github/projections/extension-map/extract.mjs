// Superego's workspace: its packages (packages/*), the app, and its bundled extensions (extensions/*), with the
// workspace packages each depends on, and what each extension declares about itself in its `about` (ExtensionAbout):
// its version, the extension API it needs, its group, whether it's required, in the Core preset or experimental, its
// halves (daemon, ui) and the pane kinds it draws.
import {emit, evaluate, evidence, exists, files, literal, objectOf, parse, propName, props, readJson, read, ts, walk} from '../lib/superego.mjs'

// pnpm-workspace.yaml's `packages:` globs (a dir, or a dir/* of them).
const globs = []
let inPackages = false
for (const line of read('pnpm-workspace.yaml').split('\n')) {
  if (/^\S/.test(line)) inPackages = /^packages:\s*$/.test(line)
  else if (inPackages) {
    const m = /^\s+-\s+['"]?([^'"#\s]+)['"]?/.exec(line)
    if (m) globs.push(m[1])
  }
}

const all = files()
const dirs = new Set()
for (const glob of globs) {
  if (glob.endsWith('/*')) {
    const base = glob.slice(0, -2)
    for (const path of all) {
      const m = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^/]+)/package\\.json$`).exec(path)
      if (m) dirs.add(`${base}/${m[1]}`)
    }
  } else if (exists(`${glob}/package.json`)) dirs.add(glob)
}

const kindOf = dir => (dir.startsWith('extensions/') ? 'extension' : dir.startsWith('packages/') ? 'package' : dir === 'app' ? 'app' : 'tooling')

// An extension's `about`: the object literal typed `satisfies ExtensionAbout` (or `: ExtensionAbout`) in its src.
function aboutOf(dir) {
  for (const path of all.filter(p => p.startsWith(`${dir}/src/`) && /\.tsx?$/.test(p) && !/\.test\./.test(p))) {
    const source = parse(path)
    if (!source?.text.includes('ExtensionAbout')) continue
    let found
    walk(source, node => {
      if (found) return
      if (ts.isSatisfiesExpression?.(node) && /ExtensionAbout/.test(node.type.getText(source)) && ts.isObjectLiteralExpression(node.expression)) found = {object: node.expression, path}
      if (ts.isVariableDeclaration(node) && node.type && /^ExtensionAbout$/.test(node.type.getText(source)) && node.initializer) found = objectOf(node.initializer, path)
    })
    if (found) return found
  }
}

const entities = []
const byName = new Map()
for (const dir of [...dirs].sort()) {
  const pkg = readJson(`${dir}/package.json`)
  const kind = kindOf(dir)
  const id = `${kind}:${dir}`
  byName.set(pkg.name, id)
  const data = {package: pkg.name, directory: dir}
  if (pkg.description) data.description = pkg.description
  const halves = Object.keys(pkg.exports ?? {}).map(k => k.replace(/^\.\/?/, '')).filter(k => ['daemon', 'ui'].includes(k))
  let label = pkg.name
  if (kind === 'extension') {
    data.halves = halves
    const about = aboutOf(dir)
    if (about) {
      const p = props(about.object)
      const get = key => (p.get(key) && ts.isPropertyAssignment(p.get(key)) ? literal(p.get(key).initializer, about.path) : undefined)
      label = get('name') ?? label
      for (const key of ['title', 'version', 'api', 'group', 'required', 'core', 'experimental']) {
        const value = get(key)
        if (value !== undefined) data[key] = value
      }
      // Pane kinds by key alone: a description may be built at runtime, a key a constant (`[CHANGES]`).
      const panes = p.get('panes') && ts.isPropertyAssignment(p.get('panes')) && objectOf(p.get('panes').initializer, about.path)
      if (panes) {
        data.panes = panes.object.properties
          .map(q => (q.name && ts.isComputedPropertyName(q.name) ? evaluate(q.name.expression, panes.path) : propName(q.name)))
          .filter(k => typeof k === 'string')
          .sort()
      }
      data.preset = data.required ? 'required' : data.experimental ? 'experimental' : data.core ? 'core' : 'full'
    }
  }
  entities.push({id, kind, label, data, evidence: evidence(`${dir}/package.json`)})
}

const relationships = []
for (const entity of entities) {
  const pkg = readJson(`${entity.data.directory}/package.json`)
  for (const [field, kind] of [['dependencies', 'dependsOn'], ['peerDependencies', 'dependsOn'], ['devDependencies', 'devDependsOn']]) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      const to = byName.get(name)
      if (!to || !String(range).startsWith('workspace:') || to === entity.id) continue
      const id = `${kind}:${entity.id}->${to}`
      if (relationships.some(r => r.from === entity.id && r.to === to)) continue
      relationships.push({id, kind, from: entity.id, to, data: {range}})
    }
  }
}

emit({
  entities,
  relationships,
  metadata: {analysis: 'pnpm-workspace.yaml globs; each package.json and its workspace: dependencies; an extension\'s `about` (satisfies ExtensionAbout) from its src.'},
})
