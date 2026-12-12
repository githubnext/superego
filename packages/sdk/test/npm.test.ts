// The `@superegotools/sdk` package (installed as `superego`) as npm.ts makes it for a release: its manifest and what its files import. Installing it from
// a registry by the alias and running an extension's tests against it (`node packages/sdk/npm.ts test <version>`)
// needs npm's registry: the release's workflow does that, before publishing.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildPackage } from '../npm.ts'

let out: string
let dir: string
let json: { name: string; version: string; exports: Record<string, string | { types: string; default: string }>; files: string[]; dependencies: Record<string, string>; peerDependencies: Record<string, string>; license: string; repository: { url: string } }
beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'superego-npm-'))
  dir = await buildPackage('0.17.0', out)
  json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as typeof json
}, 240_000)
afterAll(() => rmSync(out, { recursive: true, force: true }))

it("is `@superegotools/sdk` at the release's version, public, with what a published package needs", () => {
  expect(json).toMatchObject({ name: '@superegotools/sdk', version: '0.17.0', license: 'MIT', repository: { url: 'git+https://github.com/githubnext/superego.git' } })
  expect(json).not.toHaveProperty('private')
  expect(existsSync(join(dir, 'LICENSE'))).toBe(true)
  // An author installs it under the name they import.
  expect(readFileSync(join(dir, 'README.md'), 'utf8')).toContain('npm install --save-dev superego@npm:@superegotools/sdk@0.17.0')
})

it('exports each entry as declarations and JS, both there', () => {
  expect(Object.keys(json.exports)).toEqual(['.', './ui', './unstable', './testing', './package.json'])
  for (const [entry, at] of Object.entries(json.exports)) {
    if (typeof at === 'string') continue
    for (const file of [at.types, at.default]) expect(existsSync(join(dir, file)), `${entry}: ${file}`).toBe(true)
  }
})

it("imports none of Superego's own packages, and only outside packages it depends on, each at one version", () => {
  const dist = join(dir, 'dist')
  const imported = new Set<string>()
  for (const file of readdirSync(dist)) {
    const text = readFileSync(join(dist, file), 'utf8')
    expect(text, file).not.toMatch(/['"]@superegotools\//)
    // As the bundler writes them: statements at a line's start, and import() calls, double-quoted.
    for (const [, a, b, c] of text.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s*"([^"]+)"|^import\s*"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gms)) {
      const id = (a ?? b ?? c)!
      if (id.startsWith('.')) continue
      const name = id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0]!
      if (!id.startsWith('node:') && !builtinModules.includes(name)) imported.add(name)
    }
  }
  expect(imported.size).toBeGreaterThan(5)
  for (const name of imported) expect(json.dependencies[name] ?? json.peerDependencies[name], name).toBeDefined()
  expect(json.peerDependencies).toMatchObject({ react: '^19' })
  // Pinned: what it was built and tested against. Only the types an author has their own copy of go by range.
  for (const [name, version] of Object.entries(json.dependencies)) {
    if (!name.startsWith('@types/')) expect(version, name).toMatch(/^\d+\.\d+\.\d+/)
  }
})
