// `electron-vite build`, unless out/ already holds the build of these sources: for the tests that run the built app
// (smoke, showcase, look), which would otherwise build it every time. The build's inputs (the sources it bundles, the
// configs, the lockfile and what is installed) are hashed into out/.build-stamp, along with what the build wrote; a
// change to either (an edit, a rebase, `pnpm install`, `pnpm dev` writing its own out/main) builds again. A new commit
// with the same sources only rewrites the commit the build says it's from (out/main/commit.json).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { devApp } from '@superegotools/cli'
import { writeCommit } from '@superegotools/daemon/client'
import config from '../superego.config.ts'

const app = new URL('..', import.meta.url).pathname
const root = join(app, '..')
const out = join(app, 'out')
const STAMP = join(out, '.build-stamp')

const sources = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
  'app/src', 'app/electron.vite.config.ts', 'app/superego.config.ts', 'app/package.json', 'packages', 'extensions', 'profiles',
  ':!packages/*/test', ':!extensions/*/test', ':!profiles/*/test', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json')
  .split('\0').filter((path) => path && existsSync(join(root, path)))
const hash = createHash('sha256')
for (const path of [...sources, 'node_modules/.pnpm/lock.yaml'].sort()) {
  hash.update(`${path}\0`)
  if (existsSync(join(root, path))) hash.update(readFileSync(join(root, path)))
}
const experiments = process.env.SUPEREGO_EXPERIMENTS === '1'
hash.update(`experiments=${experiments}`)
const inputs = hash.digest('hex')

const [built, wrote] = existsSync(STAMP) ? readFileSync(STAMP, 'utf8').split('\n') : []
// out/main/build.txt is left out of what the build wrote (smoke changes it and puts it back), so it's looked for here:
// a build without it is incomplete.
if (built === inputs && wrote === outputs() && existsSync(join(out, 'main/build.txt'))) {
  console.log('app: out/ is up to date, not building')
  writeCommit(app, join(out, 'main'))
} else {
  rmSync(STAMP, { force: true })
  const build = spawnSync(join(app, 'node_modules/.bin/electron-vite'), experiments ? ['build', '--mode', 'experiments'] : ['build'], { cwd: app, stdio: 'inherit' })
  if (build.status !== 0) process.exit(build.status ?? 1)
  writeFileSync(STAMP, `${inputs}\n${outputs()}\n`)
}
// The development bundle a built checkout's daemons run on (`superego connect --start` from here: smoke's second
// machine), made now if it isn't there. Left to the first `connect --start`, it was made inside the 30s a link waits
// for hello: on a busy machine that wasn't enough, and each retry killed it and began again.
devApp(app, config)

/** What the build wrote: every file in out/ with its size and time. */
function outputs(): string {
  if (!existsSync(out)) return ''
  const hash = createHash('sha256')
  for (const entry of readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort()) {
    // Rewritten on their own: the commit on every run; the build (of the files hashed here) as smoke changes it and puts it back.
    if (entry === STAMP || entry === join(out, 'main/commit.json') || entry === join(out, 'main/build.txt')) continue
    const { size, mtimeMs } = statSync(entry)
    hash.update(`${relative(out, entry)}\0${size}\0${mtimeMs}\0`)
  }
  return hash.digest('hex')
}

function git(...args: string[]): string {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}
