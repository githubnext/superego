// What `pnpm release` (app/scripts/release.ts) publishes where, apart from running it: the GitHub repository the app
// updates from, the addresses of its release's files, the order the Linux packages go up in, and how the Mac sees the
// Linux packages built on GitHub Actions through (driveLinuxRun).
import { execFileSync } from 'node:child_process'
import type { AppConfig } from '@superegotools/protocol'
import { linuxArtifactName, linuxUpdateFeedName, updateFeedJson } from './package.ts'

/**
 * The GitHub repository whose newest release the app updates from: the one source of where a release goes, read from
 * the app config's `updateFeed` (`https://github.com/<owner>/<repo>/releases/latest/download/update.json`). The Mac's
 * feed, Linux's feed folder beside it, and the files the feeds name all follow from it.
 */
export function releaseRepo(updateFeed: string | undefined): string {
  const match = updateFeed?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/latest\/download\/update\.json$/)
  if (!match) throw new Error(`The app config's updateFeed (${updateFeed ?? 'none'}) isn't a GitHub repository's newest release's update.json: the release would never reach it.`)
  return match[1]!
}

/** Where a release `tag` of `repo` puts its files, and where the feeds that name them are. */
export function releaseUrls(repo: string, tag: string) {
  const base = `https://github.com/${repo}/releases`
  return {
    /** The folder of the newest release's files: Linux's feed (latest-linux*.yml) and the Mac's (update.json). */
    feedFolder: `${base}/latest/download/`,
    guide: `https://github.com/${repo}/blob/${tag}/docs/getting-started.md`,
    macFeed: `${base}/latest/download/update.json`,
    /** A file of this release, by name: what a feed names, so a release published meanwhile can't pair it with another. */
    file: (name: string) => `${base}/download/${tag}/${name}`,
  }
}

/** Only the ZIP ships with the initial release. Link to the tagged guide for the later uploads. */
export function releaseNotes(urls: ReturnType<typeof releaseUrls>, version: string, zipName: string, notes: string) {
  const zipUrl = urls.file(zipName)
  const github = `## Downloads

- [macOS (Apple Silicon) ZIP](${zipUrl}) — Unzip and move Superego.app to Applications.
- [Linux (x64 and arm64) installation instructions](${urls.guide}#superego-on-linux)
- [Windows (WSL) installation instructions](${urls.guide}#superego-on-windows-wsl)

Linux packages and the Windows installer appear under Assets after the Mac ZIP.

## What's new

${notes}
`
  return { github, feed: updateFeedJson({ version, zipUrl, notes }) }
}

/**
 * The `gh` calls that add the Linux `packages` and their `feed` to the release `tag` of `repo`, in order: the packages
 * (each AppImage with its signature, `<AppImage>.sig`) first, then the feed in a call of its own, so it's never live
 * before the AppImage it names is there (gh uploads a call's files in parallel). `--clobber`: a rerun after a partial
 * upload replaces what's there. An AppImage without its signature isn't uploaded: the app would refuse it.
 */
export function linuxUploads({ repo, tag, packages, feed }: { repo: string; tag: string; packages: string[]; feed: string }): string[][] {
  for (const file of packages) {
    if (file.endsWith('.AppImage') && !packages.includes(`${file}.sig`)) throw new Error(`${file} has no signature beside it (${file}.sig): the app would refuse it as an update.`)
  }
  const upload = (files: string[]) => ['release', 'upload', tag, ...files, '--clobber', '--repo', repo]
  return [upload(packages), upload([feed])]
}

/** Which Linux packages a run of release-linux.yml builds: both (as a release does), or one. */
export type LinuxArchChoice = 'both' | 'x64' | 'arm64'

/** What `pnpm release` on a Mac does about the Linux packages: see them published, leave them, or do only that. */
export type LinuxMode = 'wait' | 'no-wait' | 'only'

/** `pnpm release`'s arguments. */
export interface ReleaseArgs {
  version: string
  publish: boolean
  signingKeyFile?: string
  linux: LinuxMode
  arch: LinuxArchChoice
  /** `--linux-run <id>`: the Release Linux run whose packages to publish (only them), rather than a new one. */
  linuxRun?: string
  /** `--out <dir>` (Linux, `--no-publish`): where the packages built are copied. */
  out?: string
}

/**
 * `pnpm release`'s arguments: `<version> [--no-publish] [--signing-key <file>] [--out <dir>] [--no-wait-linux |
 * --linux-only [--arch both|x64|arm64] [--linux-run <id>]]`, in any order. Throws for an argument it doesn't know, or
 * an arch that isn't one.
 */
export function releaseArgs(argv: string[]): ReleaseArgs {
  let version = ''
  let publish = true
  let signingKeyFile: string | undefined
  let linux: LinuxMode = 'wait'
  let arch: string = 'both'
  let linuxRun: string | undefined
  let out: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--no-publish') publish = false
    else if (arg === '--signing-key') signingKeyFile = argv[++i] ?? ''
    else if (arg.startsWith('--signing-key=')) signingKeyFile = arg.slice('--signing-key='.length)
    else if (arg === '--no-wait-linux') linux = linux === 'only' ? 'only' : 'no-wait'
    else if (arg === '--linux-only') linux = 'only'
    else if (arg === '--arch') arch = argv[++i] ?? ''
    else if (arg.startsWith('--arch=')) arch = arg.slice('--arch='.length)
    else if (arg === '--linux-run') linuxRun = argv[++i] ?? ''
    else if (arg.startsWith('--linux-run=')) linuxRun = arg.slice('--linux-run='.length)
    else if (arg === '--out') out = argv[++i] ?? ''
    else if (arg.startsWith('--out=')) out = arg.slice('--out='.length)
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}.`)
    else version ||= arg.replace(/^v/, '')
  }
  if (arch !== 'both' && arch !== 'x64' && arch !== 'arm64') throw new Error(`--arch is both, x64 or arm64, not ${arch || 'nothing'}.`)
  if (linuxRun !== undefined && !/^\d+$/.test(linuxRun)) throw new Error(`--linux-run is a run's id, not ${linuxRun || 'nothing'}.`)
  if (out === '') throw new Error('--out needs a folder.')
  if (linuxRun !== undefined) linux = 'only'
  return {
    version, publish, linux, arch,
    ...(signingKeyFile !== undefined ? { signingKeyFile } : {}), ...(linuxRun !== undefined ? { linuxRun } : {}), ...(out !== undefined ? { out } : {}),
  }
}

/** Where Linux releases read the secret key they sign updates with, unless `--signing-key <file>` says. */
export const SIGNING_KEY_ENV = 'SUPEREGO_UPDATE_SIGNING_KEY'

/**
 * The secret key the Linux packages are signed with (update-signature.ts): the file `--signing-key` names, or the key
 * itself in SUPEREGO_UPDATE_SIGNING_KEY. Throws, saying how to give it, when there's none, it's unreadable, or it isn't
 * the key the app (`appPublicKey`, update-key.ts as built) checks updates against: an update it signed would be
 * refused by every app.
 */
export function linuxSigningKey({ file, env, appPublicKey, readFile, parse }: {
  file: string | undefined
  env: NodeJS.ProcessEnv
  appPublicKey: string
  readFile(path: string): string
  /** update-signature.ts's parseSecretKey: the key's public half, in minisign's format. */
  parse(secretKey: string): { publicKey: string }
}): string {
  let key: string
  if (file !== undefined) {
    if (!file) throw new Error('--signing-key needs the file the secret key is in.')
    try {
      key = readFile(file)
    } catch (error) {
      throw new Error(`The signing key can't be read (${error instanceof Error ? error.message : String(error)}).`)
    }
  } else if (env[SIGNING_KEY_ENV]) {
    key = env[SIGNING_KEY_ENV]!
  } else {
    throw new Error(`Linux updates are signed, and there's no signing key: pass --signing-key <file>, or put the key in ${SIGNING_KEY_ENV} (see docs/releasing.md; \`pnpm update-key\` makes one).`)
  }
  let publicKey: string
  try {
    ({ publicKey } = parse(key))
  } catch (error) {
    throw new Error(`The signing key isn't usable: ${error instanceof Error ? error.message : String(error)}.`)
  }
  const line = (text: string) => text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('untrusted comment:'))
  if (line(publicKey) !== line(appPublicKey)) {
    throw new Error(`The signing key isn't the one the app trusts (its public key is ${line(publicKey)}, the app's ${line(appPublicKey)} in packages/app/src/update-key.ts): its updates would be refused.`)
  }
  return key
}

/** The public key in update-key.ts's source (as `git show` reads it at the commit being released). */
export function publicKeyInSource(source: string): string {
  const match = source.match(/UPDATE_PUBLIC_KEY = `([^`]*)`/)
  if (!match) throw new Error('packages/app/src/update-key.ts has no UPDATE_PUBLIC_KEY')
  return match[1]!
}

/** The workflow that builds a release's Linux packages, unsigned, as an artifact per architecture (linuxArtifact). */
export const LINUX_WORKFLOW = 'release-linux.yml'
export const linuxArtifact = (arch: string) => `superego-linux-${arch}`

/**
 * The workflow that publishes a release's `superego` package to npm (packages/sdk/npm.ts), by trusted publishing: npm
 * trusts this file of the repository's, by name.
 */
export const NPM_WORKFLOW = 'release-npm.yml'

/** A run of a release's workflow (release-linux.yml, release-npm.yml), as `gh run list --json` has it. */
export interface WorkflowRun {
  databaseId: number
  displayTitle: string
  event: string
  headSha: string
  status: string
  conclusion?: string
  createdAt: string
  url?: string
}
export const RUN_FIELDS = 'databaseId,displayTitle,event,headSha,status,conclusion,createdAt,url'

/** A commit can have several release tags. Both workflows put the exact tag in their run-name. */
export function findRun(runs: WorkflowRun[], { displayTitle, headSha }: { displayTitle: string; headSha: string }): WorkflowRun | undefined {
  return runs
    .filter((run) => run.event === 'release' && run.displayTitle === displayTitle && run.headSha === headSha)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
}

function publishedRun(gh: Gh, repo: string, workflow: typeof LINUX_WORKFLOW | typeof NPM_WORKFLOW, tag: string, headSha: string) {
  const title = workflow === LINUX_WORKFLOW ? 'Release Linux' : 'Release npm'
  const runs = readGhJson<WorkflowRun[]>(gh, ['run', 'list', '--repo', repo, '--workflow', workflow, '--event', 'release', '--limit', '50', '--json', RUN_FIELDS])
  return findRun(runs, { displayTitle: `${title} ${tag}`, headSha })
}

/** Only the dispatch response distinguishes simultaneous requests for the same version and arch.
 * Don't use readGhJson here: retrying an unreadable response would start another build. */
function dispatchLinux(gh: Gh, repo: string, version: string, arch: LinuxArchChoice): string {
  const output = gh.read(['api', `repos/${repo}/actions/workflows/${LINUX_WORKFLOW}/dispatches`, '-f', 'ref=main',
    '-f', `inputs[version]=${version}`, '-f', `inputs[arch]=${arch}`, '-F', 'return_run_details=true'])
  const error = `No valid run ID returned for Release Linux v${version} (${arch}). Check gh run list --repo ${repo} --workflow ${LINUX_WORKFLOW} before dispatching again.`
  let id: number
  try {
    id = JSON.parse(output).workflow_run_id
  } catch (cause) {
    throw new Error(error, { cause })
  }
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(error)
  return String(id)
}

export type LinuxArch = 'x64' | 'arm64'

/** The packages an architecture's run builds, AppImage first (unsigned: no `.sig`, and no feed, which go up from the Mac). */
export function linuxPackageNames(app: AppConfig, version: string, arch: LinuxArch): string[] {
  return [linuxArtifactName(app, version, arch, 'AppImage'), linuxArtifactName(app, version, arch, 'tar.gz'), ...(arch === 'x64' ? ['install-wsl.ps1'] : [])]
}

/** The files a release's Linux packages for `arches` add to it: what's missing of them in `assets` (its files' names). */
export function missingLinuxAssets({ app, version, arches, assets }: { app: AppConfig; version: string; arches: LinuxArch[]; assets: string[] }): string[] {
  const expected = arches.flatMap((arch) => {
    const [appImage, ...rest] = linuxPackageNames(app, version, arch)
    return [appImage!, `${appImage}.sig`, ...rest, linuxUpdateFeedName(arch)]
  })
  return expected.filter((name) => !assets.includes(name))
}

/** The architectures an arch choice builds. */
export const linuxArches = (arch: LinuxArchChoice): LinuxArch[] => arch === 'both' ? ['x64', 'arm64'] : [arch]

/** gh, as driveLinuxRun uses it: `read` returns what it prints, `stream` shows it as it goes; both throw if it fails. */
export interface Gh {
  read(args: string[]): string
  stream(args: string[]): void
}

/**
 * The environment gh's output is read in: nothing on its stdout but what was asked for. No update notice, prompt,
 * spinner, colour, pager or forced terminal (GH_FORCE_TTY, CLICOLOR_FORCE: colour and escape sequences in a pipe), and
 * mise quiet, as gh is often its shim.
 */
export function ghReadEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { GH_FORCE_TTY: _tty, CLICOLOR_FORCE: _colorForce, FORCE_COLOR: _forceColor, ...rest } = env
  return { ...rest, GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1', GH_SPINNER_DISABLED: '1', NO_COLOR: '1', CLICOLOR: '0', GH_PAGER: 'cat', MISE_QUIET: '1' }
}

/**
 * gh run as `command` in `cwd`: `read` with ghReadEnv, no stdin, its stderr shown rather than read, its stdout trimmed;
 * `stream` with the terminal's stdio.
 */
export function processGh({ cwd, command = 'gh', env = process.env }: { cwd: string; command?: string; env?: NodeJS.ProcessEnv }): Gh {
  return {
    read: (args) => execFileSync(command, args, { cwd, env: ghReadEnv(env), encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim(),
    stream: (args) => { execFileSync(command, args, { cwd, env, stdio: 'inherit' }) },
  }
}

/**
 * What `gh args` prints, as `parse` has it, asked a second time when `parse` refuses the first (gh has printed
 * something else before its output now and then). Throws, with the start of what it printed, if `parse` refuses both.
 */
export function readGh<T>(gh: Pick<Gh, 'read'>, args: string[], parse: (output: string) => T): T {
  let refused = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    const output = gh.read(args)
    try {
      return parse(output)
    } catch (error) {
      // Escaped: the parse error quotes the output, which a terminal would take escape sequences in as its own.
      refused = `${escapeControl((error as Error).message)}; it printed ${JSON.stringify(output.slice(0, 200))}${output.length > 200 ? '…' : ''}`
      if (!attempt) console.warn(`gh ${args.join(' ')} printed what can't be read, asking again: ${refused}`)
    }
  }
  throw new Error(`gh ${args.join(' ')} printed what can't be read, twice: ${refused}`)
}

const escapeControl = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (char) => JSON.stringify(char).slice(1, -1))

/** What `gh args` (a --json read) prints, parsed. */
export const readGhJson = <T>(gh: Pick<Gh, 'read'>, args: string[]): T => readGh(gh, args, (output) => JSON.parse(output) as T)

/** What `gh args` (a --jq read) prints, as text: refused with a control character in it (an escape sequence, say). */
export const readGhText = (gh: Pick<Gh, 'read'>, args: string[]): string => readGh(gh, args, (output) => {
  const control = output.match(/[\x00-\x08\x0b-\x1f\x7f]/)
  if (control) throw new Error(`Control character ${JSON.stringify(control[0])} at ${control.index}`)
  return output
})

/**
 * The Linux packages of the release `tag` of `repo`, built on GitHub Actions and published from here: finds the run of
 * release-linux.yml the release started (`start`: published, by tag and commit), dispatches one (workflow_dispatch,
 * for `arch`), or takes the one given; then, if `wait`, watches it to the end, downloads its artifacts into
 * `downloads`, has `publish` sign, feed and upload each architecture's (`dir`: its artifact's folder, `files`: its
 * packages there, AppImage first), and checks the release has them all. Throws, saying what failed, when any of it does.
 */
export async function driveLinuxRun({ gh, repo, tag, commit, readReceipt, app, arch, start, wait, downloads, publish, sleep, log, findAttempts = 24, interval = 5000 }: {
  gh: Gh
  repo: string
  tag: string
  app: AppConfig
  arch: LinuxArchChoice
  commit: string
  readReceipt(path: string): string
  start: 'published' | 'dispatch' | { run: string }
  wait: boolean
  downloads: string
  publish(arch: LinuxArch, files: string[]): void
  sleep(ms: number): Promise<void>
  log(line: string): void
  findAttempts?: number
  interval?: number
}): Promise<void> {
  const version = tag.replace(/^v/, '')
  let id: string
  let runUrl: string | undefined
  if (start === 'dispatch') {
    id = dispatchLinux(gh, repo, version, arch)
    log(`Started Release Linux for ${tag} (${arch}).`)
  } else if (start !== 'published') {
    id = start.run
  } else {
    let run: WorkflowRun | undefined
    for (let attempt = 0; attempt < findAttempts && !run; attempt++) {
      if (attempt) await sleep(interval)
      run = publishedRun(gh, repo, LINUX_WORKFLOW, tag, commit)
    }
    if (!run) throw new Error(`No Release Linux run for ${tag} showed up in ${Math.round(findAttempts * interval / 1000)}s (gh run list --repo ${repo} --workflow ${LINUX_WORKFLOW}).`)
    id = String(run.databaseId)
    runUrl = run.url
  }
  const url = runUrl ?? `https://github.com/${repo}/actions/runs/${id}`
  log(`Release Linux for ${tag}: ${url}`)
  if (!wait) {
    log(`Not waiting for it (--no-wait-linux). Once it's done, publish its packages: pnpm release ${version} --linux-run ${id}${arch === 'both' ? '' : ` --arch ${arch}`}`)
    return
  }

  try {
    gh.stream(['run', 'watch', id, '--repo', repo, '--exit-status'])
  } catch {
    throw new Error(`Release Linux failed for ${tag}: ${url} (gh run view ${id} --repo ${repo} --log-failed).`)
  }
  const arches = linuxArches(arch)
  // One artifact a download, each into its own folder: gh puts a lone artifact's files straight in --dir, several in a
  // folder each, so asking for them together would leave them where one arch's run can't find them.
  for (const a of arches) {
    const dir = `${downloads}/${linuxArtifact(a)}`
    try {
      gh.stream(['run', 'download', id, '--repo', repo, '--dir', dir, '--name', linuxArtifact(a)])
    } catch {
      throw new Error(`Downloading Release Linux's ${a} packages failed (${linuxArtifact(a)} of ${url}).`)
    }
    // A dispatch's head is the workflow, not the build. Check every artifact before signing any.
    const built = readReceipt(`${dir}/candidate.txt`)
    if (built !== `${tag} ${commit} ${a}`) throw new Error(`Expected ${tag} ${commit} ${a}, found ${built} in ${url}.`)
  }
  for (const a of arches) {
    const dir = `${downloads}/${linuxArtifact(a)}`
    publish(a, linuxPackageNames(app, version, a).map((name) => `${dir}/${name}`))
  }
  const assets = readGhText(gh, ['release', 'view', tag, '--repo', repo, '--json', 'assets', '--jq', '.assets[].name']).split('\n').filter(Boolean)
  const missing = missingLinuxAssets({ app, version, arches, assets })
  if (missing.length) throw new Error(`${tag} lacks ${missing.join(', ')} after uploading its Linux packages: ${url}`)
  log(`${tag} has its Linux packages (${arches.join(', ')}).`)
}

/**
 * The npm package of the release `tag` of `repo` (release-npm.yml, which its publishing started): its run found by the
 * tag and commit (`published`) and watched to the end. Throws, saying what failed and how to publish it again, when it
 * doesn't show up or fails.
 */
export async function watchNpmRun({ gh, repo, tag, published, sleep, log, findAttempts = 24, interval = 5000 }: {
  gh: Gh
  repo: string
  tag: string
  published: string
  sleep(ms: number): Promise<void>
  log(line: string): void
  findAttempts?: number
  interval?: number
}): Promise<void> {
  const again = `gh workflow run ${NPM_WORKFLOW} --repo ${repo} -f version=${tag.replace(/^v/, '')}`
  let run: WorkflowRun | undefined
  for (let attempt = 0; attempt < findAttempts && !run; attempt++) {
    if (attempt) await sleep(interval)
    run = publishedRun(gh, repo, NPM_WORKFLOW, tag, published)
  }
  if (!run) throw new Error(`No Release npm run for ${tag} showed up in ${Math.round(findAttempts * interval / 1000)}s (gh run list --repo ${repo} --workflow ${NPM_WORKFLOW}). Publish it: ${again}`)
  const url = run.url ?? `https://github.com/${repo}/actions/runs/${run.databaseId}`
  log(`Release npm for ${tag}: ${url}`)
  try {
    gh.stream(['run', 'watch', String(run.databaseId), '--repo', repo, '--exit-status'])
  } catch {
    throw new Error(`Release npm failed for ${tag}: ${url} (gh run view ${run.databaseId} --repo ${repo} --log-failed). Once it's fixed: ${again}`)
  }
  log(`${tag} is on npm.`)
}

/**
 * The `ssh` arguments that sign an AppImage on `host` (the machine with the update signing key, at `keyFile` there):
 * update-signature.ts and sign-update.ts (`sources`, as this checkout has them) written to a folder there, the AppImage
 * read from ssh's stdin into it by its own `name` (the signature names it), and its signature printed. Node there is
 * the one mise gives the checkout at `repoDir` (the repository's mise.toml), or the PATH's.
 */
export function remoteSignArgs({ host, keyFile, repoDir, name, sources }: { host: string; keyFile: string; repoDir: string; name: string; sources: { updateSignature: string; signUpdate: string } }): string[] {
  const script = [
    'set -euo pipefail',
    'd=$(mktemp -d); trap \'rm -rf "$d"\' EXIT',
    'printf %s "$1" | base64 -d > "$d/update-signature.ts"',
    'printf %s "$2" | base64 -d > "$d/sign-update.ts"',
    'cat > "$d/$3"',
    'key=$4; case $key in "~/"*) key=$HOME/${key#"~/"};; esac',
    'cd "$HOME/$5" 2>/dev/null || cd "$5" 2>/dev/null || cd',
    'if command -v mise >/dev/null; then m=mise; elif [ -x "$HOME/.local/bin/mise" ]; then m=$HOME/.local/bin/mise; else m=; fi',
    'if [ -n "$m" ]; then "$m" exec -- node "$d/sign-update.ts" "$d/$3" "$key"; else node "$d/sign-update.ts" "$d/$3" "$key"; fi',
  ].join('\n')
  const b64 = (text: string) => Buffer.from(text).toString('base64')
  const command = ['bash', '-c', script, 'sign', b64(sources.updateSignature), b64(sources.signUpdate), name, keyFile, repoDir].map(shellQuote).join(' ')
  return ['-o', 'BatchMode=yes', host, command]
}

/** `text` as one word to a POSIX shell. */
export const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
