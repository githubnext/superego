// What `pnpm release` (app/scripts/release.ts) publishes where, apart from running it: the GitHub repository the app
// updates from, the addresses of its release's files, and the order the Linux packages go up in.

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
    macFeed: `${base}/latest/download/update.json`,
    /** A file of this release, by name: what a feed names, so a release published meanwhile can't pair it with another. */
    file: (name: string) => `${base}/download/${tag}/${name}`,
  }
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

/** `pnpm release`'s arguments: `<version> [--no-publish] [--signing-key <file>]`, in any order. */
export function releaseArgs(argv: string[]): { version: string; publish: boolean; signingKeyFile?: string } {
  let version = ''
  let publish = true
  let signingKeyFile: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--no-publish') publish = false
    else if (arg === '--signing-key') signingKeyFile = argv[++i] ?? ''
    else if (arg.startsWith('--signing-key=')) signingKeyFile = arg.slice('--signing-key='.length)
    else if (!arg.startsWith('--')) version ||= arg.replace(/^v/, '')
  }
  return { version, publish, ...(signingKeyFile !== undefined ? { signingKeyFile } : {}) }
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
