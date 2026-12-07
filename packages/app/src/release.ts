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
 * first, then the feed in a call of its own, so it's never live before the AppImage it names is there (gh uploads a
 * call's files in parallel). `--clobber`: a rerun after a partial upload replaces what's there.
 */
export function linuxUploads({ repo, tag, packages, feed }: { repo: string; tag: string; packages: string[]; feed: string }): string[][] {
  const upload = (files: string[]) => ['release', 'upload', tag, ...files, '--clobber', '--repo', repo]
  return [upload(packages), upload([feed])]
}
