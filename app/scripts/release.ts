// `pnpm release <version>`: build Superego <version> and publish it as a GitHub release: on a Mac, the release itself;
// then on Linux, the Linux packages added to it.
//
// By hand, from any checkout or worktree of the repository. What it builds is a commit, in a worktree of its own (a
// fresh `pnpm install`, `pnpm typecheck`, which stops it on a commit that doesn't type-check, then the package), so the
// main checkout, which other work fast-forwards all the time, is never touched. The version isn't committed: it goes
// into the package and onto the tag.
//
// On a Mac that can sign and notarize (see notary.ts), it releases the local main as it is now. Nothing leaves this
// Mac until the app is notarized; then main and an annotated tag v<version> on the commit built are pushed, and a
// GitHub release (gh) gets the zip and, as its notes, the version's section of CHANGELOG.md (Unreleased's notes, moved
// under the version and tightened first: the release stops early without it). Beside the zip goes update.json, the
// feed the released app updates from (the app config's `updateFeed` is the newest release's): it names this version
// and its zip, with the same notes.
//
// On Linux, after that, it builds the tag's commit into an AppImage and a tar.gz for this machine's architecture, and
// uploads them to the release: once on an x64 machine and once on an arm64 one (the native modules are the machine's
// own; nothing is cross-built), as .github/workflows/release-linux.yml does on GitHub Actions once the release is
// published. The tag and the release must be there already. After them goes the architecture's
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
// there is one, else main, and signs it if it has the key.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { linuxArtifactName, linuxUpdateFeed, linuxUpdateFeedName, updateFeedJson } from '@superego/app/package'
import { linuxSigningKey, linuxUploads, publicKeyInSource, releaseArgs, releaseRepo, releaseUrls } from '@superego/app/release'
import { parseSecretKey, signFile, verifyFile } from '@superego/app/update-signature'
import app from '../superego.config.ts'
import { developerId, notaryAuth } from './notary.ts'

const here = new URL('..', import.meta.url).pathname
const run = (command: string, args: string[], cwd = here) => execFileSync(command, args, { cwd, stdio: 'inherit' })
const read = (command: string, args: string[], cwd = here) => execFileSync(command, args, { cwd, encoding: 'utf8' }).trim()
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
const { version, publish, signingKeyFile } = releaseArgs(process.argv.slice(2))
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) fail(`usage: pnpm release <version> [--no-publish] [--signing-key <file>]   (e.g. 0.1.0; the latest is ${latest})`)
const tag = `v${version}`
if (process.platform !== 'darwin' && process.platform !== 'linux') fail(`Releasing is on macOS (the release) and Linux (its Linux packages), not ${process.platform}.`)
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
  const origin = read('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'])
  if (origin !== repo) fail(`This checkout's GitHub repository is ${origin}, but the app updates from ${repo}'s releases (superego.config.ts's updateFeed): release from ${repo}, or change updateFeed.`)
}

/**
 * `commit` built in a worktree of its own and packaged by scripts/package.ts with `packageArgs`: the worktree, and the
 * files `made` finds in its app's dist/ (throwing for one missing). If it fails, nothing has been published, and the
 * worktree is kept to look at.
 */
function build(commit: string, packageArgs: string[], made: (dist: string) => string[], env: NodeJS.ProcessEnv = process.env): { tree: string; files: string[] } {
  const tree = mkdtempSync(join(tmpdir(), `superego-release-${tag}-`))
  run('git', ['worktree', 'add', '--detach', tree, commit])
  const appDir = join(tree, 'app')
  try {
    run('pnpm', ['install', '--frozen-lockfile'], tree)
    // The commit released type-checks, as built here (electron-vite's build doesn't check types).
    try {
      run('pnpm', ['typecheck'], tree)
    } catch {
      throw new Error(`pnpm typecheck fails on ${commit.slice(0, 8)}: fix it on main, then release again.`)
    }
    run('pnpm', ['exec', 'electron-vite', 'build'], appDir)
    execFileSync('node', ['scripts/package.ts', '--version', version, ...packageArgs], { cwd: appDir, stdio: 'inherit', env })
    return { tree, files: made(join(appDir, 'dist')) }
  } catch (error) {
    console.error(`\nThe release stopped before anything left this machine: ${(error as Error).message}\nIts worktree is kept to look at: ${tree}`)
    console.error(`(remove it with: git worktree remove --force ${tree})`)
    throw error
  }
}

if (process.platform === 'linux') {
  // The Linux packages, for this machine's architecture, added to the release the Mac made.
  run('git', ['fetch', '--quiet', 'origin', 'main', '--tags'])
  const tagged = succeeds('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])
  if (publish && !tagged) fail(`${tag} isn't tagged: release it on a Mac first (pnpm release ${version}), then here to add the Linux packages.`)
  if (publish) {
    checkOrigin()
    if (!succeeds('gh', ['release', 'view', tag, '--repo', repo])) fail(`There's no GitHub release for ${tag}: release it on a Mac first (pnpm release ${version}).`)
  }
  const commit = read('git', ['rev-parse', `${tagged ? tag : 'main'}^{commit}`])
  // The key the AppImage is signed with: the one the commit's app checks its updates against. Without it nothing's
  // uploaded; a build to try out goes unsigned.
  let signingKey: string | undefined
  try {
    signingKey = linuxSigningKey({
      file: signingKeyFile, env: process.env, readFile: (path) => readFileSync(path, 'utf8'), parse: parseSecretKey,
      appPublicKey: (() => {
        if (!succeeds('git', ['cat-file', '-e', `${commit}:packages/app/src/update-key.ts`])) throw new Error(`${commit.slice(0, 8)} has no packages/app/src/update-key.ts: it's from before Linux updates were signed.`)
        return publicKeyInSource(read('git', ['show', `${commit}:packages/app/src/update-key.ts`]))
      })(),
    })
  } catch (error) {
    if (publish || signingKeyFile !== undefined) fail((error as Error).message)
    console.warn(`Not signing the AppImage: ${(error as Error).message}`)
  }
  console.log(`Building ${tag} for Linux (${process.arch}): ${tagged ? tag : 'main'} at ${read('git', ['log', '-1', '--format=%h %s', commit])}`)
  // The feed's folder: where update.json is, beside which goes this architecture's latest-linux*.yml.
  const { tree, files: packages } = build(commit, ['--update-feed', urls.feedFolder], (dist) => {
    const files = ['AppImage', 'tar.gz'].map((ext) => join(dist, linuxArtifactName(app, version, process.arch, ext)))
    for (const file of files) if (!existsSync(file)) throw new Error(`No ${basename(file)} in ${dist}`)
    // The feed names this release's AppImage by its tag, not the newest release's: a release published meanwhile
    // can't pair this feed with another AppImage.
    const appImage = files[0]!
    // Its signature, beside it: checked here as the app will, by the key it trusts.
    if (signingKey) {
      writeFileSync(`${appImage}.sig`, signFile(appImage, signingKey))
      verifyFile(appImage, readFileSync(`${appImage}.sig`, 'utf8'), parseSecretKey(signingKey).publicKey)
      files.push(`${appImage}.sig`)
    }
    // Windows' installer (WSL), with the x64 AppImage it installs: `irm <release>/latest/download/install-wsl.ps1 | iex`.
    const windowsInstaller = join(dist, '..', 'scripts', 'windows', 'install-wsl.ps1')
    if (process.arch === 'x64' && existsSync(windowsInstaller)) files.push(windowsInstaller)
    const feed = join(dist, linuxUpdateFeedName(process.arch))
    writeFileSync(feed, linuxUpdateFeed({ version, appImage, url: urls.file(basename(appImage)) }))
    return [...files, feed]
  })
  const feed = packages.pop()!
  if (!publish) {
    console.log(`\nBuilt, not published:\n  ${[...packages, feed].join('\n  ')}\n(remove it with: git worktree remove --force ${tree})`)
    process.exit(0)
  }
  const uploads = linuxUploads({ repo, tag, packages, feed })
  try {
    for (const upload of uploads) run('gh', upload)
  } catch (error) {
    console.error(`\nUploading failed. The packages are kept; fix what's wrong above, then by hand, in order:`)
    for (const upload of uploads) console.error(`  gh ${upload.join(' ')}`)
    console.error(`  git worktree remove --force ${tree}`)
    throw error
  }
  run('git', ['worktree', 'remove', '--force', tree])
  console.log(`\nAdded ${[...packages, feed].map((file) => basename(file)).join(', ')} to ${tag}: ${read('gh', ['release', 'view', tag, '--repo', repo, '--json', 'url', '--jq', '.url'])}`)
  process.exit(0)
}

// macOS: the release itself.
// Everything that could stop it, before the minutes of installing, building and notarizing.
run('git', ['fetch', '--quiet', 'origin', 'main', '--tags'])
if (succeeds('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`])) fail(`${tag} is already tagged.`)
if (!succeeds('git', ['merge-base', '--is-ancestor', 'origin/main', 'main'])) fail('origin/main has commits main doesn\'t: bring them into main first.')
checkOrigin()
// The release's notes: the version's section of main's CHANGELOG.md, written as Unreleased and moved under its version.
const changelog = read('git', ['show', 'main:CHANGELOG.md'])
const section = changelog.split(/^## /m).find((part) => part.split('\n')[0]!.trim() === version)
const notes = section?.slice(section.indexOf('\n') + 1).trim()
if (!notes) fail(`CHANGELOG.md on main has no "## ${version}" section: move Unreleased's notes under it (and tighten them) first.`)
const identity = developerId()
notaryAuth()

const commit = read('git', ['rev-parse', 'main'])
console.log(`Releasing ${tag}: main at ${read('git', ['log', '-1', '--format=%h %s', commit])}`)
// The environment carries what notary.ts read from this checkout's .env, which the worktree doesn't have.
const { tree, files: [zip = ''] } = build(commit, ['--notarize', '--update-feed', urls.macFeed], (dist) => {
  const name = readdirSync(dist).find((file) => file.startsWith(`Superego-${version}-`) && file.endsWith('.zip'))
  if (!name) throw new Error(`No Superego-${version}-*.zip in ${dist}`)
  return [join(dist, name)]
}, { ...process.env, SUPEREGO_SIGN_IDENTITY: identity })

if (!publish) {
  console.log(`\nBuilt and notarized, not published: ${zip}\n(remove it with: git worktree remove --force ${tree})`)
  process.exit(0)
}

run('git', ['tag', '--annotate', tag, '-m', `Superego ${version}`, commit])
const notesFile = join(tree, 'release-notes.md')
writeFileSync(notesFile, `${notes}\n`)
// The feed, as the newest release's asset: the zip it names is this release's.
const feed = join(tree, 'update.json')
writeFileSync(feed, updateFeedJson({ version, notes: notes!, zipUrl: urls.file(basename(zip)) }))
try {
  run('git', ['push', 'origin', `${commit}:refs/heads/main`, `refs/tags/${tag}`])
  run('gh', ['release', 'create', tag, zip, feed, '--verify-tag', '--latest', '--title', `Superego ${version}`, '--notes-file', notesFile])
} catch (error) {
  console.error(`\nPublishing failed. The notarized zip is kept: ${zip}`)
  console.error(`Fix what's wrong above, then by hand (the tag is made${succeeds('git', ['ls-remote', '--exit-code', 'origin', `refs/tags/${tag}`]) ? ' and pushed' : ', not pushed'}):`)
  console.error(`  git push origin ${commit}:refs/heads/main refs/tags/${tag}`)
  console.error(`  gh release create ${tag} ${zip} ${feed} --verify-tag --latest --title "Superego ${version}" --notes-file ${notesFile}`)
  console.error(`  git worktree remove --force ${tree}`)
  throw error
}
run('git', ['worktree', 'remove', '--force', tree])
console.log(`\nReleased ${tag}: ${read('gh', ['release', 'view', tag, '--json', 'url', '--jq', '.url'])}`)
console.log(`Now its Linux packages: GitHub Actions builds them (Release Linux, once its run is approved: gh run list --workflow release-linux.yml).`)
