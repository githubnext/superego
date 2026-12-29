// A stand-in for `gh`, for tests and look.sh's github scene: run as `node fake-gh.cjs <dir> <gh's arguments>` by a `gh`
// on a PATH of its own (fake-gh.ts writes one). It answers from <dir>/github.json (who's signed in, the pull requests
// GitHub has as GraphQL nodes by `owner/repo#number` on any host, each branch's, a rate limit, a failure; a pull request's
// files changed, listed or made up by the thousand, and repositories' .gitattributes) and logs each call to
// <dir>/calls.jsonl.
const fs = require('node:fs')
const path = require('node:path')
const dir = process.argv[2]
const args = process.argv.slice(3)
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), prompt: process.env.GH_PROMPT_DISABLED }) + '\n')
const world = JSON.parse(fs.readFileSync(path.join(dir, 'github.json'), 'utf8'))
// Written at once, before any exit: a large answer through a pipe would be cut short by process.exit otherwise.
const out = (text) => {
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length;) {
    try { at += fs.writeSync(1, bytes, at) } catch (error) { if (error.code !== 'EAGAIN') throw error }
  }
}
const fail = (text, code = 1) => { process.stderr.write(text + '\n'); process.exit(code) }
const signedOut = 'You are not logged into any GitHub hosts. To log in, run: gh auth login'
if (args[0] === '--version') { out('gh version 2.99.0 (fake)\n'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') {
  if (!world.login) fail(signedOut)
  const hosts = Object.fromEntries(['github.com', ...(world.hosts ?? [])].map((host) => [host, [{ state: 'success', active: true, host, login: world.login }]]))
  out(JSON.stringify({ hosts }))
  process.exit(0)
}
if (!world.login) fail('To get started with GitHub CLI, please run:  gh auth login', 4)
if (args[0] === 'pr' && args[1] === 'list') {
  if (world.listFailing) fail(world.listFailing)
  // A repository's open ones (`--state open`, no `--head`): every open one GitHub holds here, newest first.
  if (!args.includes('--head')) {
    const open = Object.values(world.prs ?? {}).filter((p) => p.state === 'OPEN').sort((a, b) => b.number - a.number)
    out(JSON.stringify(open.map((p) => ({ number: p.number, title: p.title, url: p.url, isDraft: Boolean(p.isDraft) }))))
    process.exit(0)
  }
  const branch = args[args.indexOf('--head') + 1]
  // Each a URL, opened now (the later, the newer), or `{ url, createdAt }`.
  out(JSON.stringify((world.branches?.[branch] ?? []).map((p, i) => typeof p === 'string' ? { url: p, createdAt: new Date(Date.now() + i * 1000).toISOString() } : p)))
  process.exit(0)
}
/** A pull request's files changed (`world.files[owner/repo#number]`): `{ head, files }`, or `{ head, made: { count, lines } }`
 * for that many made up (a line each in most, a lockfile, a generated file and a huge one among them), as GitHub lists them:
 * the first 3000 only (`listsAll`: GraphQL's list all of them, past what the files API gives). Each `{ path, additions, deletions, status, patch }` (no patch: GitHub left it out). */
function filesOf(key, graphql = false) {
  const spec = world.files?.[key]
  if (!spec) return undefined
  const files = spec.files ?? made(spec.made)
  return { head: spec.head, total: files.length, files: graphql && spec.listsAll ? files : files.slice(0, 3000) }
}
function made({ count, lines }) {
  const each = Math.max(1, Math.floor(lines / count))
  return Array.from({ length: count }, (_, i) => {
    const path = i === 1 ? 'pnpm-lock.yaml' : i === 2 ? 'src/generated/schema.ts' : i === 3 ? 'src/huge.ts' : `src/part-${String(Math.floor(i / 100)).padStart(3, '0')}/file-${String(i).padStart(5, '0')}.ts`
    const n = i === 3 ? 20000 : i === 1 ? 4000 : each
    return { path, additions: n, deletions: 0, status: 'added', made: n }
  })
}
const patchOf = (f) => f.patch !== undefined ? f.patch : f.made ? `@@ -0,0 +1,${f.made} @@\n` + Array.from({ length: f.made }, (_, j) => `+export const value${j} = ${j} // ${f.path}`).join('\n') : undefined
if (args[4] === 'graphql' && args.at(-1).includes('card: ')) {
  const card = args.at(-1).includes('card: issue(number: 42)')
    ? { title: 'Keep the selection when switching tabs', state: 'CLOSED', bodyText: 'Returning to a tab resets the selection to the first row.' }
    : { title: 'Restore the selected row', state: 'OPEN', isDraft: true, bodyText: 'Remember the selection separately for each tab.' }
  out('HTTP/2 200 OK\r\n\r\n' + JSON.stringify({ data: { repository: { card } } }))
  process.exit(0)
}
if (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.includes('files(first:'))) {
  if (world.failing) fail(world.failing)
  if (world.filesFailing) fail(world.filesFailing)
  const query = args.find((a) => a.startsWith('query=')).slice(6)
  const [, owner, repo] = /repository\(owner: "([^"]+)", name: "([^"]+)"\)/.exec(query)
  const number = /pullRequest\(number: (\d+)\)/.exec(query)[1]
  const first = Number(/files\(first: (\d+)/.exec(query)[1])
  const after = /after: "([^"]+)"/.exec(query)?.[1]
  const listed = filesOf(owner + '/' + repo + '#' + number, true)
  if (!listed) fail('gh: Could not resolve to a PullRequest with the number of ' + number + '.')
  const from = after ? Number(Buffer.from(after, 'base64').toString()) : 0
  const nodes = listed.files.slice(from, from + first).map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, changeType: (f.status ?? 'modified').toUpperCase().replace('REMOVED', 'DELETED') }))
  const end = from + nodes.length
  const sum = (k) => (world.files[owner + '/' + repo + '#' + number].files ?? made(world.files[owner + '/' + repo + '#' + number].made)).reduce((n, f) => n + f[k], 0)
  const pullRequest = { headRefOid: listed.head, changedFiles: listed.total, additions: sum('additions'), deletions: sum('deletions'), files: { pageInfo: { hasNextPage: end < listed.files.length, endCursor: Buffer.from(String(end)).toString('base64') }, nodes } }
  out('HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 4999\n\n' + JSON.stringify({ data: { rateLimit: { remaining: world.remaining ?? 4999, resetAt: '2030-01-01T00:00:00Z' }, repository: { pullRequest } } }))
  process.exit(0)
}
if (args[0] === 'api' && args[1] === '-i' && /^repos\//.test(args[args.length - 1])) {
  if (world.failing) fail(world.failing)
  if (world.rateLimitedUntil && Date.now() / 1000 < world.rateLimitedUntil) {
    out('HTTP/2.0 403 Forbidden\nX-Ratelimit-Remaining: 0\nX-Ratelimit-Reset: ' + world.rateLimitedUntil + '\n\n{"message":"API rate limit exceeded"}')
    fail('gh: API rate limit exceeded (HTTP 403)')
  }
  const url = new URL('https://api.github.com/' + args[args.length - 1])
  const head = (status) => `HTTP/2.0 ${status}\nX-Ratelimit-Remaining: ${world.remaining ?? 4999}\nX-Ratelimit-Reset: 1893456000\n\n`
  let m = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/files$/.exec(url.pathname)
  if (m) {
    if (world.patchesFailing) fail(world.patchesFailing)
    const listed = filesOf(m[1] + '/' + m[2] + '#' + m[3])
    if (!listed) { out(head('404 Not Found') + '{"message":"Not Found"}'); fail('gh: Not Found (HTTP 404)') }
    const size = Number(url.searchParams.get('per_page') ?? 30)
    const page = Number(url.searchParams.get('page') ?? 1)
    const files = listed.files.slice((page - 1) * size, page * size).map((f) => {
      const patch = patchOf(f)
      return { filename: f.path, status: f.status ?? 'modified', additions: f.additions, deletions: f.deletions, ...(f.previous ? { previous_filename: f.previous } : {}),
        blob_url: `https://github.com/${m[1]}/${m[2]}/blob/${listed.head}/${f.path}`, ...(patch !== undefined ? { patch } : {}) }
    })
    out(head('200 OK') + JSON.stringify(files))
    process.exit(0)
  }
  // The whole diff (GitHub's diff media type): each listed file's patch under git's headers.
  m = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(url.pathname)
  if (m && args.includes('Accept: application/vnd.github.diff')) {
    const listed = filesOf(m[1] + '/' + m[2] + '#' + m[3])
    if (!listed) { out(head('404 Not Found') + '{"message":"Not Found"}'); fail('gh: Not Found (HTTP 404)') }
    const diff = listed.files.map((f) => `diff --git a/${f.path} b/${f.path}\n--- a/${f.path}\n+++ b/${f.path}\n${patchOf(f) ?? ''}`).join('\n') + '\n'
    out(head('200 OK') + diff)
    process.exit(0)
  }
  m = /^\/repos\/([^/]+)\/([^/]+)\/contents\/\.gitattributes$/.exec(url.pathname)
  if (m) {
    const text = world.attributes?.[m[1] + '/' + m[2]]
    if (text === undefined) { out(head('404 Not Found') + '{"message":"Not Found"}'); fail('gh: Not Found (HTTP 404)') }
    out(head('200 OK') + JSON.stringify({ name: '.gitattributes', encoding: 'base64', content: Buffer.from(text).toString('base64') }))
    process.exit(0)
  }
}
if (args[0] === 'api' && args[1] === 'graphql') {
  if (world.failing) fail(world.failing)
  if (world.rateLimitedUntil && Date.now() / 1000 < world.rateLimitedUntil) {
    out('HTTP/2.0 403 Forbidden\nX-Ratelimit-Remaining: 0\nX-Ratelimit-Reset: ' + world.rateLimitedUntil + '\n\n{"message":"API rate limit exceeded"}')
    fail('gh: API rate limit exceeded (HTTP 403)')
  }
  const query = args.find((a) => a.startsWith('query=')).slice(6)
  const data = { rateLimit: { remaining: 4999, resetAt: '2030-01-01T00:00:00Z' } }
  const errors = []
  for (const [, alias, owner, repo, number] of query.matchAll(/(p\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ pullRequest\(number: (\d+)\)/g)) {
    const node = world.prs?.[owner + '/' + repo + '#' + number]
    data[alias] = { pullRequest: node ?? null }
    if (!node) errors.push({ type: 'NOT_FOUND', path: [alias, 'pullRequest'], message: 'Could not resolve to a PullRequest with the number of ' + number + '.' })
  }
  out('HTTP/2.0 200 OK\nX-Ratelimit-Remaining: 4999\n\n' + JSON.stringify(errors.length ? { data, errors } : { data }))
  process.exit(errors.length ? 1 : 0)
}
fail('fake gh: no answer for ' + args.join(' '))
