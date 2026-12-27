// `pnpm release <version>`: build Superego <version> and publish it as a GitHub release: on a Mac, the release itself,
// which sees its Linux packages through GitHub Actions; on Linux (what Actions runs), the Linux packages added to it.
//
// By hand, from any checkout or worktree of the repository. What it builds is a commit, in a worktree of its own (a
// fresh `pnpm install`, `pnpm typecheck`, which stops it on a commit that doesn't type-check, then the package), so the
// main checkout, which other work fast-forwards all the time, is never touched. The version isn't committed: it goes
// into the package and onto the tag.
//
// On a Mac that can sign and notarize (see notary.ts), it releases the local main as it is now. Nothing is published
// until the checks pass and the app is notarized; then main and an annotated tag v<version> on the commit built are pushed, and a
// GitHub release (gh) gets the zip and download links before the version's section of CHANGELOG.md (Unreleased's notes, moved
// under the version and tightened first: the release stops early without it). Beside the zip goes update.json, the
// feed the released app updates from (the app config's `updateFeed` is the newest release's): it names this version
// and its zip, with only the changelog notes.
//
// Publishing it also starts release-npm.yml, which publishes the SDK's package, `@superegotools/sdk`, at the version
// to npm (packages/sdk/npm.ts); the release watches that run first, and fails at the end if it did.
//
// Publishing it starts the Linux packages' build on GitHub Actions (release-linux.yml), unsigned: the update signing key
// never goes to GitHub. The release then finds that run (by tag and commit), watches it to the end, downloads its
// packages, has each AppImage signed on the machine with the key (SUPEREGO_SIGN_HOST, default workbox, over ssh:
// remoteSignArgs), checks the signature here by the key the commit's app trusts, writes each architecture's feed and
// uploads them all, then checks the release has every Linux file; failing, and saying what, if any of it does. It
// checks ssh reaches that machine, and the key is there, before building. `--no-wait-linux` leaves the run once it's
// found, and says how to publish its packages later (`--linux-run <id>`). `--linux-only [--arch both|x64|arm64]` does
// only the Linux packages, for a release there already: it dispatches the workflow (as Actions → Run workflow does),
// or takes the run `--linux-run` names, then the same.
//
// On Linux, it builds the tag's commit into an AppImage and a tar.gz for this machine's architecture, and
// uploads them to the release (the native modules are the machine's own; nothing is cross-built). The tag and the
// release must be there already. After them goes the architecture's
// feed, latest-linux.yml (x64) or latest-linux-arm64.yml, which the released AppImage updates from: the package's feed
// is the folder of the app config's `updateFeed`, the newest release's files. Until it's there, a Linux app finds no
// update (a missing feed is no update), so the Mac's release needn't wait for it. The AppImage is signed with
// Superego's update key (update-signature.ts), its signature uploaded beside it (`<AppImage>.sig`): the secret key from
// `--signing-key <file>`, or SUPEREGO_UPDATE_SIGNING_KEY; it must be the key the commit's app trusts (update-key.ts),
// and without it nothing is uploaded. On x64, Windows' installer (scripts/windows/install-wsl.ps1) goes up with them.
//
// Where it all goes is the app config's `updateFeed`'s repository (`releaseRepo`): origin must be it.
//
// `--no-publish` stops before anything is uploaded or tagged: the package, to try out. On Linux it builds the tag if
// there is one, else main, and signs it if it has the key; `--out <dir>` copies the packages there (what GitHub
// Actions does, without the key, for the Mac to sign and publish).
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { linuxArtifactName, linuxUpdateFeed, linuxUpdateFeedName, macArtifactName } from '@superegotools/app/package'
import { driveLinuxRun, type LinuxArch, watchNpmRun, linuxSigningKey, linuxUploads, processGh, publicKeyInSource, readGhText, releaseArgs, releaseNotes, releaseRepo, releaseUrls, remoteSignArgs } from '@superegotools/app/release'
import { parseSecretKey, signFile, verifyFile } from '@superegotools/app/update-signature'
import app from '../superego.config.ts'
import { assertCandidate, checkRelease, stage } from './release-checks.ts'
import { developerId, notaryAuth } from './notary.ts'

const here = new URL('..', import.meta.url).pathname
const run = (command: string, args: string[], cwd = here) => execFileSync(command, args, { cwd, stdio: 'inherit' })
const read = (command: string, args: string[], cwd = here) => execFileSync(command, args, { cwd, encoding: 'utf8' }).trim()
/** gh, its output read as a machine's (processGh, readGhText). */
const gh = processGh({ cwd: here })
const succeeds = (command: string, args: string[]) => {
  try {
    execFileSync(command, args, { cwd: here, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const latest = read('git', ['tag', '--list', 'v*', '--sort=-v:refname']).split('\n')[0] || 'none yet'
const usage = `usage: pnpm release <version> [--no-publish] [--signing-key <file>] [--out <dir>] [--no-wait-linux | --linux-only [--arch both|x64|arm64] [--linux-run <id>]]   (e.g. 0.1.0; the latest is ${latest})`
let args: ReturnType<typeof releaseArgs> | undefined
try {
  args = releaseArgs(process.argv.slice(2))
} catch (error) {
  fail(`${(error as Error).message}\n${usage}`)
}
const { version, publish, signingKeyFile, linux, arch, linuxRun, out } = args!
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) fail(usage)
const tag = `v${version}`
if (linux !== 'only' && process.platform !== 'darwin' && process.platform !== 'linux') fail(`Releasing is on macOS (the release) and Linux (its Linux packages), not ${process.platform}.`)
let repo = ''
try {
  repo = releaseRepo(app.updateFeed)
} catch (error) {
  fail((error as Error).message)
}
const urls = releaseUrls(repo, tag)
/** gh works on origin's repository: the one the app updates from, or the release would go where no app looks. */
function checkOrigin() {
  run('gh', ['auth', 'status'])
  const origin = readGhText(gh, ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
  if (origin !== repo) fail(`This checkout's GitHub repository is ${origin}, but the app updates from ${repo}'s releases (superego.config.ts's updateFeed): release from ${repo}, or change updateFeed.`)
}

/** The public key the app at `commit` checks Linux updates against (its update-key.ts). */
function appPublicKey(commit: string): string {
  if (!succeeds('git', ['cat-file', '-e', `${commit}:packages/app/src/update-key.ts`])) throw new Error(`${commit.slice(0, 8)} has no packages/app/src/update-key.ts: it's from before Linux updates were signed.`)
  return publicKeyInSource(read('git', ['show', `${commit}:packages/app/src/update-key.ts`]))
}

/**
 * `appImage`'s signature, by `sign` (the `.sig`'s text), written beside it as `<AppImage>.sig` after it's checked as
 * the app will, by the key it trusts (`publicKey`): its path.
 */
function signAppImage(appImage: string, sign: (appImage: string) => string, publicKey: string): string {
  const signature = sign(appImage)
  verifyFile(appImage, signature, publicKey)
  writeFileSync(`${appImage}.sig`, signature)
  return `${appImage}.sig`
}

/**
 * The architecture's feed (latest-linux*.yml), written beside `appImage`: its path. It names this release's AppImage by
 * its tag, not the newest release's: a release published meanwhile can't pair this feed with another AppImage.
 */
function writeLinuxFeed(arch: string, appImage: string): string {
  const feed = join(dirname(appImage), linuxUpdateFeedName(arch))
  writeFileSync(feed, linuxUpdateFeed({ version, appImage, url: urls.file(basename(appImage)) }))
  return feed
}

/** The packages, then their feed, uploaded to the release (linuxUploads); if it fails, how to finish by hand. */
function uploadLinux(packages: string[], feed: string, cleanup: string) {
  const uploads = linuxUploads({ repo, tag, packages, feed })
  try {
    for (const upload of uploads) run('gh', upload)
  } catch (error) {
    console.error(`\nUploading failed. The packages are kept; fix what's wrong above, then by hand, in order:`)
    for (const upload of uploads) console.error(`  gh ${upload.join(' ')}`)
    console.error(`  ${cleanup}`)
    throw error
  }
}

// The machine that signs the Linux packages built on GitHub Actions: the one with the update signing key (never
// GitHub). docs/releasing.md, The update signing key.
const signHost = process.env.SUPEREGO_SIGN_HOST || 'workbox'
const signKeyFile = process.env.SUPEREGO_SIGN_KEY || '~/.config/superego/update-signing.key'
const signRepo = process.env.SUPEREGO_SIGN_REPO || 'dev/superego'

/** ssh reaches the signing machine without a prompt, and the key is there: before anything is built or published. */
function checkSignHost() {
  const keyPath = signKeyFile.replace(/^~\//, '')
  try {
    execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', signHost, `test -r ${keyPath.startsWith('/') ? '' : '"$HOME"/'}'${keyPath}'`], { stdio: 'inherit', timeout: 60_000 })
  } catch {
    fail(`The Linux packages are signed on ${signHost} (SUPEREGO_SIGN_HOST), with the key at ${signKeyFile} there (SUPEREGO_SIGN_KEY): ssh can't reach it without a prompt, or the key isn't there.`)
  }
}

/** `appImage`'s signature, made on the signing machine (remoteSignArgs): the AppImage goes there, its .sig comes back. */
function signRemotely(appImage: string): string {
  const updateSignature = fileURLToPath(import.meta.resolve('@superegotools/app/update-signature'))
  const sources = { updateSignature: readFileSync(updateSignature, 'utf8'), signUpdate: readFileSync(join(dirname(updateSignature), 'sign-update.ts'), 'utf8') }
  console.log(`Signing ${basename(appImage)} on ${signHost}`)
  try {
    return execFileSync('ssh', remoteSignArgs({ host: signHost, keyFile: signKeyFile, repoDir: signRepo, name: basename(appImage), sources }), {
      stdio: [openSync(appImage, 'r'), 'pipe', 'inherit'], encoding: 'utf8', timeout: 15 * 60_000,
    })
  } catch {
    throw new Error(`Signing ${basename(appImage)} on ${signHost} failed (see above).`)
  }
}

/**
 * The Linux packages of the release, built unsigned by GitHub Actions (release-linux.yml): its run found (the one the
 * release's publishing started, by tag and commit), dispatched (`--linux-only`) or given (`--linux-run`), watched to the
 * end (unless `--no-wait-linux`), its packages downloaded, each AppImage signed on the signing machine, its feed
 * written, all uploaded, and the release checked for them. Exits non-zero, saying what failed, if any of it does.
 */
async function linuxPackages(start: 'published' | 'dispatch' | { run: string }, commit: string) {
  const downloads = mkdtempSync(join(tmpdir(), `superego-release-${tag}-linux-`))
  try {
    const publicKey = appPublicKey(commit)
    await driveLinuxRun({
      gh, repo, tag, commit, app, arch: start === 'published' ? 'both' : arch, start, wait: linux !== 'no-wait', downloads,
      readReceipt: path => readFileSync(path, 'utf8').trim(),
      publish: (linuxArch: LinuxArch, files: string[]) => {
        for (const file of files) if (!existsSync(file)) throw new Error(`The run's ${linuxArch} packages have no ${basename(file)}.`)
        const [appImage, ...rest] = files as [string, ...string[]]
        const signature = signAppImage(appImage, signRemotely, publicKey)
        uploadLinux([appImage, signature, ...rest], writeLinuxFeed(linuxArch, appImage), `rm -rf ${downloads}`)
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log: (line) => console.log(line),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    fail(`\n${start === 'published' ? `${tag} is released, but its Linux packages aren't: ` : ''}${message}\nThe packages downloaded, if any: ${downloads}\nOnce it's fixed: pnpm release ${version} --linux-only [--arch x64|arm64]`)
  }
  rmSync(downloads, { recursive: true, force: true })
}

if (linux === 'only') {
  if (!publish) fail('--linux-only and --linux-run publish packages: incompatible with --no-publish.')
  // Only the Linux packages, for a release there already: built again by GitHub Actions for `--arch` (or taken from
  // the run `--linux-run` names), then signed and uploaded from here.
  checkOrigin()
  run('git', ['fetch', '--quiet', 'origin', '--tags'])
  if (!succeeds('gh', ['release', 'view', tag, '--repo', repo])) fail(`There's no GitHub release for ${tag}: release it first (pnpm release ${version}).`)
  checkSignHost()
  const commit = read('git', ['rev-parse', `refs/tags/${tag}^{commit}`])
  if (linuxRun) {
    const run = JSON.parse(readGhText(gh, ['run', 'view', linuxRun, '--repo', repo, '--json', 'workflowName,event,displayTitle,headSha']))
    // A dispatch's head is the workflow, not what it packages: its title records the version input.
    const matches = run.event === 'release' ? run.displayTitle === `Release Linux ${tag}` && run.headSha === commit
      : run.event === 'workflow_dispatch' && ['both', 'x64', 'arm64'].some(a => run.displayTitle === `Release Linux ${version} (${a})`)
    if (run.workflowName !== 'Release Linux' || !matches) fail(`Run ${linuxRun} isn't a Release Linux build for ${tag}.`)
  }
  const tree = await candidate(commit)
  run('git', ['worktree', 'remove', '--force', tree])
  await linuxPackages(linuxRun ? { run: linuxRun } : 'dispatch', commit)
  process.exit(0)
}

/** One install for the checks and the package. Keep a failed worktree for inspection. */
async function candidate(commit: string) {
  const tree = mkdtempSync(join(tmpdir(), `superego-release-${tag}-`))
  run('git', ['worktree', 'add', '--detach', tree, commit])
  console.log(`Release candidate ${commit} (remove with: git worktree remove --force ${tree})`)
  await checkRelease(tree, commit, publish)
  return tree
}

async function build(commit: string, packageArgs: string[], made: (dist: string) => string[], env: NodeJS.ProcessEnv = process.env) {
  const tree = await candidate(commit)
  const appDir = join(tree, 'app')
  await stage('electron-vite build', () => run('pnpm', ['exec', 'electron-vite', 'build'], appDir))
  await stage('package', () => execFileSync('node', ['scripts/package.ts', '--version', version, ...packageArgs], { cwd: appDir, stdio: 'inherit', env }))
  if (publish || out) assertCandidate(tree, commit)
  return { tree, files: made(join(appDir, 'dist')) }
}

if (process.platform === 'linux') {
  // The Linux packages, for this machine's architecture, added to the release the Mac made.
  run('git', ['fetch', '--quiet', '--force', 'origin', 'main', '--tags'])
  const tagged = succeeds('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])
  if (publish && !tagged) fail(`${tag} isn't tagged: release it on a Mac first (pnpm release ${version}), then here to add the Linux packages.`)
  if (publish) {
    checkOrigin()
    if (!succeeds('gh', ['release', 'view', tag, '--repo', repo])) fail(`There's no GitHub release for ${tag}: release it on a Mac first (pnpm release ${version}).`)
  }
  const ref = tagged ? `refs/tags/${tag}` : 'refs/heads/main'
  const commit = read('git', ['rev-parse', `${ref}^{commit}`])
  // The key the AppImage is signed with: the one the commit's app checks its updates against. Without it nothing's
  // uploaded; a build to try out goes unsigned.
  let signingKey: string | undefined
  try {
    signingKey = linuxSigningKey({
      file: signingKeyFile, env: process.env, readFile: (path) => readFileSync(path, 'utf8'), parse: parseSecretKey,
      appPublicKey: appPublicKey(commit),
    })
  } catch (error) {
    if (publish || signingKeyFile !== undefined) fail((error as Error).message)
    console.warn(`Not signing the AppImage: ${(error as Error).message}`)
  }
  console.log(`Building ${tag} for Linux (${process.arch}): ${ref} at ${read('git', ['log', '-1', '--format=%h %s', commit])}`)
  // The feed's folder: where update.json is, beside which goes this architecture's latest-linux*.yml.
  const { tree, files: packages } = await build(commit, ['--update-feed', urls.feedFolder], (dist) => {
    const files = ['AppImage', 'tar.gz'].map((ext) => join(dist, linuxArtifactName(app, version, process.arch, ext)))
    for (const file of files) if (!existsSync(file)) throw new Error(`No ${basename(file)} in ${dist}`)
    const appImage = files[0]!
    // Its signature, beside it: checked here as the app will, by the key it trusts.
    if (signingKey) files.push(signAppImage(appImage, (file) => signFile(file, signingKey), parseSecretKey(signingKey).publicKey))
    // Windows' installer (WSL), with the x64 AppImage it installs: `irm <release>/latest/download/install-wsl.ps1 | iex`.
    const windowsInstaller = join(dist, '..', 'scripts', 'windows', 'install-wsl.ps1')
    if (process.arch === 'x64' && existsSync(windowsInstaller)) files.push(windowsInstaller)
    return [...files, writeLinuxFeed(process.arch, appImage)]
  })
  const feed = packages.pop()!
  if (!publish) {
    // `--out`: the packages copied out of the worktree (as GitHub Actions takes them, unsigned, for the Mac to publish).
    if (out) {
      mkdirSync(out, { recursive: true })
      for (const file of packages) copyFileSync(file, join(out, basename(file)))
      writeFileSync(join(out, 'candidate.txt'), `${tag} ${commit} ${process.arch}\n`)
      run('git', ['worktree', 'remove', '--force', tree])
      console.log(`\nBuilt, not published, into ${out}:\n  ${packages.map((file) => basename(file)).join('\n  ')}`)
      process.exit(0)
    }
    console.log(`\nBuilt, not published:\n  ${[...packages, feed].join('\n  ')}\n(remove it with: git worktree remove --force ${tree})`)
    process.exit(0)
  }
  uploadLinux(packages, feed, `git worktree remove --force ${tree}`)
  run('git', ['worktree', 'remove', '--force', tree])
  console.log(`\nAdded ${[...packages, feed].map((file) => basename(file)).join(', ')} to ${tag}: ${readGhText(gh, ['release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'])}`)
  process.exit(0)
}

// macOS: the release itself.
// Everything that could stop it, before the minutes of installing, building and notarizing.
run('git', ['fetch', '--quiet', '--force', 'origin', 'main', '--tags'])
if (succeeds('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])) fail(`${tag} is already tagged.`)
const commit = read('git', ['rev-parse', 'refs/heads/main^{commit}'])
if (!succeeds('git', ['merge-base', '--is-ancestor', 'origin/main', commit])) fail('origin/main has commits main doesn\'t: bring them into main first.')
checkOrigin()
if (publish && linux === 'wait') checkSignHost()
// The release's notes: the version's section of main's CHANGELOG.md, written as Unreleased and moved under its version.
const changelog = read('git', ['show', `${commit}:CHANGELOG.md`])
const section = changelog.split(/^## /m).find((part) => part.split('\n')[0]!.trim() === version)
const notes = section?.slice(section.indexOf('\n') + 1).trim()
if (!notes) fail(`CHANGELOG.md on main has no "## ${version}" section: move Unreleased's notes under it (and tighten them) first.`)
const identity = developerId()
notaryAuth()

console.log(`Releasing ${tag}: main at ${read('git', ['log', '-1', '--format=%h %s', commit])}`)
// The environment carries what notary.ts read from this checkout's .env, which the worktree doesn't have.
const { tree, files: [zip = ''] } = await build(commit, ['--notarize', '--update-feed', urls.macFeed], (dist) => {
  const file = join(dist, macArtifactName(app, version, 'arm64'))
  if (!existsSync(file)) throw new Error(`No ${file}`)
  return [file]
}, { ...process.env, SUPEREGO_SIGN_IDENTITY: identity })

if (!publish) {
  console.log(`\nBuilt and notarized, not published: ${zip}\n(remove it with: git worktree remove --force ${tree})`)
  process.exit(0)
}

run('git', ['tag', '--annotate', tag, '-m', `Superego ${version}`, commit])
const notesFile = join(tree, 'release-notes.md')
const release = releaseNotes(urls, version, basename(zip), notes!)
writeFileSync(notesFile, release.github)
// The feed, as the newest release's asset: the zip it names is this release's.
const feed = join(tree, 'update.json')
writeFileSync(feed, release.feed)
const receipt = join(tree, 'candidate.txt')
writeFileSync(receipt, `${tag} ${commit}\n`)
try {
  run('git', ['push', 'origin', `${commit}:refs/heads/main`, `refs/tags/${tag}`])
  run('gh', ['release', 'create', tag, zip, feed, receipt, '--verify-tag', '--latest', '--title', `Superego ${version}`, '--notes-file', notesFile])
} catch (error) {
  console.error(`\nPublishing failed. The notarized zip is kept: ${zip}`)
  console.error(`Fix what's wrong above, then by hand (the tag is made${succeeds('git', ['ls-remote', '--exit-code', 'origin', `refs/tags/${tag}`]) ? ' and pushed' : ', not pushed'}):`)
  console.error(`  git push origin ${commit}:refs/heads/main refs/tags/${tag}`)
  console.error(`  gh release create ${tag} ${zip} ${feed} ${receipt} --verify-tag --latest --title "Superego ${version}" --notes-file ${notesFile}`)
  console.error(`  git worktree remove --force ${tree}`)
  throw error
}
run('git', ['worktree', 'remove', '--force', tree])
console.log(`\nReleased ${tag}: ${readGhText(gh, ['release', 'view', tag, '--json', 'url', '--jq', '.url'])}`)
// Publishing it started its npm package's run and its Linux packages' on GitHub Actions: the package first (minutes),
// its failure said again at the end, as the Linux packages go on without it.
let npmFailed: string | undefined
try {
  await watchNpmRun({ gh, repo, tag, published: commit, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log: (line) => console.log(line) })
} catch (error) {
  npmFailed = (error as Error).message
  console.error(`\n${tag} isn't on npm: ${npmFailed}\n`)
}
await linuxPackages('published', commit)
if (npmFailed) fail(`\n${tag} is released, but its npm package isn't: ${npmFailed}`)
