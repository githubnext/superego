// git, daemon half: what changed in a thread's folder, by git, for the Changes pane; and what `@changes:<base>` names,
// for the agent (which changes, and how to read them).
import { execFile } from 'node:child_process'
import { obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineDaemonExtension } from '@superego/daemon'
import { about, BASES, BASES_OF, DIFF, MENTION, type Base, type BaseChoice, type Changes } from './shared.ts'

/** A base a folder offers, with the commit it measures from; whether HEAD is a commit (not before the first). */
type Offered = BaseChoice & { ref: string }
type Git = (args: string[]) => Promise<string>

const gitIn = (cwd: string): Git => (args) => new Promise<string>((done, fail) => execFile('git', ['-C', cwd, ...args], { maxBuffer: 16 * 1024 * 1024 }, (error, out) => error ? fail(error) : done(out)))

/**
 * The bases `cwd` offers, each with the commit it measures from, its default first (since the branch left the default
 * branch, on any other branch; uncommitted, on the default branch); undefined when it isn't a git repository.
 */
async function offeredIn(git: Git): Promise<{ offered: Offered[]; fallback: Offered; head: boolean } | undefined> {
  // For what git may rightly not have (a HEAD before the first commit, an upstream, a merge base): undefined.
  const maybe = (args: string[]) => git(args).then((out) => out.trim() || undefined, () => undefined)
  if (await maybe(['rev-parse', '--is-inside-work-tree']) !== 'true') return undefined
  // Before the first commit, HEAD is nothing: the empty tree stands in for it, and there's no default branch to be off.
  const [head, current, upstream, found] = await Promise.all([
    maybe(['rev-parse', '--verify', '-q', 'HEAD']),
    maybe(['symbolic-ref', '--short', '-q', 'HEAD']),
    maybe(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    defaultBranch(maybe),
  ])
  const start = head ?? (await git(['hash-object', '-t', 'tree', '/dev/null'])).trim()
  const main = head ? found : undefined
  // Each base offered, with the commit it measures from.
  const since = async (base: Base, branch: string | undefined) => {
    const ref = head && branch && await maybe(['merge-base', 'HEAD', branch])
    return ref ? [{ base, branch: branch!, ref }] : []
  }
  const offered: Offered[] = [{ base: 'uncommitted', ref: start }, { base: 'staged', ref: start }, ...(await Promise.all([
    main && current !== main.name ? since('branch', main.ref) : [],
    upstream !== main?.ref ? since('upstream', upstream) : [],
  ])).flat()]
  return { offered, fallback: offered.find((o) => o.base === 'branch') ?? offered[0]!, head: Boolean(head) }
}

/** The changes in `cwd` from `asked`, or from the folder's default base when it doesn't offer that one (or none is asked). */
export async function changesIn(cwd: string, asked?: Base): Promise<Changes> {
  const git = gitIn(cwd)
  const found = await offeredIn(git)
  if (!found) return { repo: false }
  const { base, ref } = found.offered.find((o) => o.base === asked) ?? found.fallback
  const [diff, untracked] = await Promise.all([
    git(['diff', ...(base === 'staged' ? ['--cached'] : []), '--no-color', '--no-ext-diff', ref]),
    base === 'staged' ? [] : git(['ls-files', '--others', '--exclude-standard']).then((out) => out.split('\n').filter(Boolean)),
  ])
  return { repo: true, base, ref, diff, untracked, bases: found.offered.map(({ ref: _ref, ...choice }) => choice) }
}

/**
 * What `@changes:<base>` names in `cwd`, for the agent: which changes, and the git command that reads them (from the
 * commit the base measures from, as it is now). Undefined when the folder doesn't offer that base.
 */
export async function changesMention(cwd: string, base: string): Promise<string | undefined> {
  const found = await offeredIn(gitIn(cwd))
  const choice = found?.offered.find((o) => o.base === base)
  if (!found || !choice) return undefined
  const q = (command: string) => `\`${command}\``
  const untracked = ` and ${q('git ls-files --others --exclude-standard')} for the files not tracked yet`
  switch (choice.base) {
    case 'staged': return `the staged changes in this thread's folder (the index against HEAD). Read them with ${q('git diff --cached')} there.`
    case 'uncommitted': return `the uncommitted changes in this thread's folder (the working tree against HEAD). Read them with ${q(`git diff ${found.head ? 'HEAD' : choice.ref}`)} there,${untracked}.`
    default: return `the changes in this thread's folder since it left ${choice.branch} (the working tree against their merge base, ${choice.ref.slice(0, 12)}). Read them with ${q(`git diff ${choice.ref}`)} there,${untracked}.`
  }
}

/**
 * The repository's default branch: the one origin's HEAD names, else main or master; by its name, and the ref to measure
 * from (the local branch, or origin's when there's none here).
 */
async function defaultBranch(maybe: (args: string[]) => Promise<string | undefined>) {
  const origin = await maybe(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])
  for (const name of origin ? [origin.replace(/^origin\//, '')] : ['main', 'master']) {
    if (await maybe(['rev-parse', '--verify', '-q', `refs/heads/${name}`])) return { name, ref: name }
    if (await maybe(['rev-parse', '--verify', '-q', `refs/remotes/origin/${name}`])) return { name, ref: `origin/${name}` }
  }
  return undefined
}

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    superego.method(DIFF, async ({ thread, base }) => changesIn((await superego.threads.get(thread)).cwd, base), {
      params: obj({ thread: str(), base: opt(oneOf(BASES)) }),
    })
    superego.method(BASES_OF, async ({ thread }): Promise<BaseChoice[]> => {
      const found = await offeredIn(gitIn((await superego.threads.get(thread)).cwd))
      return found?.offered.map(({ ref: _ref, ...choice }) => choice) ?? []
    }, { params: obj({ thread: str() }) })
    superego.mention(MENTION, ({ id, thread }) => changesMention(thread.cwd, id), { noun: 'diff' })
  },
})
