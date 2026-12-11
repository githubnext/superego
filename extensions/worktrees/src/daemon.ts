// worktrees, daemon half: a thread in a git repository can work in a worktree of its own, on a branch of its own, when
// it's started with `options: { worktrees: true }` or its profile's `options` say so, from the checkout's HEAD; or
// `{ worktrees: { base: '<ref>' } }`, from that ref (a lead's main mirrored from another machine), which then stands for
// the main branch in its status (what it's ahead of, what it's merged into), for good: gone, its status says so. As each run ends it counts what's
// uncommitted there (`dirty`, for Home's Uncommitted worktrees). Archiving removes the worktree when
// nothing in it is uncommitted, and its branch too once that's merged into the main branch, or merged elsewhere as
// another extension says (`worktrees.merged`: a pull request squashed on GitHub) (its tip kept with the thread);
// unarchiving puts both back. Built on thread hooks, state with each thread, and a fact clients see
// (`facts.worktrees`).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, rename, stat } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { defineAction, defineDaemonExtension, slugOf, titleOf } from '@superegotools/daemon'
import { obj, str } from '@earendil-works/pi-schema'
import { RpcError } from '@superegotools/protocol'
import { about, MERGED, STATUS, type Worktree, type WorktreeChanges, type WorktreeStatus } from './shared.ts'

/** What a worktree being deleted is renamed with, between its name and a random suffix (see removeWorktree). */
const REMOVING = '.removing-'

/**
 * The file system as plain Node has it. The daemon runs in Electron, whose `fs` takes an `.asar` file for a folder: it
 * reads into it rather than deleting it, so a worktree with Electron in its node_modules (`default_app.asar`) was never
 * deleted (ENOTEMPTY). Electron's `original-fs` is `fs` without that; in plain Node there's none, and `fs` is plain.
 */
const plainFs = ((process.getBuiltinModule('original-fs') ?? process.getBuiltinModule('node:fs')) as typeof import('node:fs')).promises

/**
 * Delete a folder and everything in it, stopping when `signal` aborts (the daemon closing): what's left is deleted next
 * time (see sweepRemoved). Symbolic links are deleted, never followed.
 */
async function removeTree(path: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const entries = await plainFs.readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!entries) return
  await Promise.all(entries.map(async (entry) => {
    const inner = join(path, entry.name)
    if (entry.isDirectory()) return removeTree(inner, signal)
    signal.throwIfAborted()
    await plainFs.unlink(inner).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
  }))
  signal.throwIfAborted()
  await plainFs.rmdir(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
}

/** git in `cwd`: its output, trimmed; its own message when it fails, and its exit status (`status`). */
function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => execFile('git', ['-C', cwd, ...args], { maxBuffer: 16 * 1024 * 1024 }, (error, out, err) =>
    error ? fail(Object.assign(new Error(String(err).trim() || error.message), { status: error.code })) : done(String(out).trim())))
}

/**
 * `fallback` where git answers "no" by exiting 1 (`rev-parse -q --verify` finds no such ref, `symbolic-ref -q` a
 * detached HEAD, `merge-base` no common or no ancestor): an answer, not a failure. Anything else (not a repository, a
 * bad object) rejects.
 */
const orNo = <T>(fallback: T) => (error: Error & { status?: unknown }): T => {
  if (error.status === 1) return fallback
  throw error
}

/** A command's output, or '' when it fails or takes longer than `ms`. */
function run(command: string, args: string[], ms = 10_000): Promise<string> {
  return new Promise((done) => execFile(command, args, { timeout: ms, maxBuffer: 16 * 1024 * 1024 }, (_error, out) => done(String(out ?? ''))))
}

/**
 * The processes still running from a worktree about to go (a dev server, a test daemon, an app started there), stopped
 * first: once its folder is gone they'd run on for good, parented to launchd. Those whose command names a file in it,
 * and those working in it (lsof, scoped to the folder). Never this daemon or its process group: an agent's own shell
 * there is the daemon's. Asked to end (SIGTERM), then made to after a few seconds (SIGKILL).
 */
async function stopProcessesIn(path: string) {
  if (process.platform === 'win32') return
  const table = (await run('ps', ['-A', '-o', 'pid=,pgid=,command='])).split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter((m): m is RegExpMatchArray => Boolean(m))
    .map(([, pid, pgid, command]) => ({ pid: Number(pid), pgid: Number(pgid), command: command! }))
  const own = table.find((p) => p.pid === process.pid)?.pgid
  // By the path it's known by, and the real one (a temporary folder on macOS is under /private).
  const real = await realpath(path).catch(() => path)
  const inside = (file: string) => file === path || file === real || file.startsWith(`${path}/`) || file.startsWith(`${real}/`)
  const pids = new Set(table.filter((p) => p.command.includes(`${path}/`) || p.command.includes(`${real}/`)).map((p) => p.pid))
  // Every process's working folder, those in it kept: not lsof's +D, which walks every file under the folder first
  // (seconds, with a node_modules in it).
  let pid: number | undefined
  for (const line of (await run('lsof', ['-a', '-d', 'cwd', '-n', '-P', '-Fpn'])).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid !== undefined && inside(line.slice(1))) pids.add(pid)
  }
  const ours = (pid: number) => pid === process.pid || (own !== undefined && table.find((p) => p.pid === pid)?.pgid === own)
  const doomed = [...pids].filter((pid) => pid > 1 && !ours(pid))
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const signal = (pid: number, name: NodeJS.Signals) => { try { process.kill(pid, name) } catch {} }
  for (const pid of doomed) signal(pid, 'SIGTERM')
  for (let waited = 0; waited < 5000 && doomed.some(alive); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
  for (const pid of doomed.filter(alive)) signal(pid, 'SIGKILL')
}

/** What deletes the worktrees moved aside in a folder, in the background (see sweepRemoved). */
type Sweeper = (folder: string) => void

/**
 * A clean worktree, gone at once: moved aside and let go of by git, then deleted in the background. Deleting it in
 * place (`git worktree remove`) takes as long as its files do, many seconds with a node_modules in it.
 */
async function removeWorktree(path: string, root: string, sweep: Sweeper) {
  await stopProcessesIn(path)
  const aside = join(dirname(path), `.${basename(path)}${REMOVING}${randomUUID().slice(0, 8)}`)
  if (!await rename(path, aside).then(() => true, () => false)) return false
  await git(root, ['worktree', 'prune']).catch(() => {})
  sweep(dirname(path))
  return true
}

/** The folders being deleted now, so a sweep while one is doesn't start on it again. */
const deleting = new Set<string>()

/**
 * The worktrees moved aside in a repository's folder (see removeWorktree), deleted: the one just moved, and any an
 * earlier try didn't finish (the daemon closed mid-way, or it failed), so each removal tries those again too. A failure
 * is logged, and left for the next; the daemon closing stops it.
 */
async function sweepRemoved(folder: string, signal: AbortSignal) {
  for (const name of await readdir(folder).catch(() => [])) {
    const path = join(folder, name)
    if (signal.aborted) return
    if (!name.startsWith('.') || !name.includes(REMOVING) || deleting.has(path)) continue
    deleting.add(path)
    await removeTree(path, signal)
      .catch((error: unknown) => { if (!signal.aborted) console.error(`worktrees: deleting ${path} failed:`, error) })
      .finally(() => deleting.delete(path))
  }
}

/** Every repository's leftovers (see sweepRemoved), as the daemon starts. */
async function sweepAll(root: string, signal: AbortSignal) {
  for (const repo of await readdir(root).catch(() => [])) await sweepRemoved(join(root, repo), signal)
}

/** A branch's tip, or undefined when there's no such branch. */
const tipOf = (root: string, branch: string) => git(root, ['rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`]).catch(orNo(undefined))

/** Whether `commit` is `into`, or comes before it. */
const isAncestor = (root: string, commit: string, into: string) =>
  commit === into || git(root, ['merge-base', '--is-ancestor', commit, into]).then(() => true, orNo(false))

/**
 * A worktree's main branch (`main`): the ref it was started from when one was asked for (`onto`), for good: one that's
 * gone since is said (`gone`), never measured against another branch instead. Else the branch its repository's main
 * checkout is on ('' when detached), whose upstream counts too (`upstream`).
 */
const mainOf = async ({ root, onto }: Pick<Worktree, 'root' | 'onto'>): Promise<{ main: string; upstream?: boolean; gone?: string }> => {
  if (onto) return await git(root, ['rev-parse', '-q', '--verify', `${onto}^{commit}`]).then(() => true, orNo(false)) ? { main: onto } : { main: '', gone: onto }
  return { main: await git(root, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(orNo('')), upstream: true }
}

/** How many files' changes a status lists, the rest counted (`more`). */
const FILES = 30

/**
 * Where a branch's own work starts: the commit it was last rebased onto (its reflog), else the one it was made at
 * (kept with it, else its reflog's first), else where it meets the main branch.
 */
async function baseOf(tree: Worktree, tip: string, main: string) {
  // A branch with no reflog (logging off, or made without one) has none to read: an answer, not a failure.
  const logged = await git(tree.root, ['reflog', 'exists', `refs/heads/${tree.branch}`]).then(() => true, orNo(false))
  const log = logged ? (await git(tree.root, ['reflog', 'show', '--format=%H %gs', `refs/heads/${tree.branch}`])).split('\n').filter(Boolean) : []
  const onto = log.map((line) => / onto ([0-9a-f]{40})$/.exec(line)?.[1]).find(Boolean)
  if (onto) return onto
  if (tree.base) return tree.base
  if (log.length) return log.at(-1)!.split(' ')[0]!
  return main ? git(tree.root, ['merge-base', main, tip]).catch(orNo(undefined)) : undefined
}

/** What `tip` changed since `base` (from where the two meet, should `base` not be an ancestor any more: a reset). */
async function changesOf(root: string, base: string, tip: string): Promise<WorktreeChanges> {
  const out = await git(root, ['diff', '--numstat', `${base}...${tip}`])
  const files = out.split('\n').filter(Boolean).map((line) => {
    const [added, removed, ...path] = line.split('\t')
    // A binary file counts no lines ("-").
    return { path: path.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }
  })
  const sum = (key: 'added' | 'removed') => files.reduce((n, f) => n + f[key], 0)
  return { files: files.slice(0, FILES), added: sum('added'), removed: sum('removed'), ...(files.length > FILES ? { more: files.length - FILES } : {}) }
}

/** A worktree as it stands (`worktrees.status`): its branch's tip, or the one kept when archiving deleted it. */
async function statusOf(tree: Worktree): Promise<WorktreeStatus> {
  const tip = await tipOf(tree.root, tree.branch) ?? tree.commit
  const { main, gone } = await mainOf(tree)
  const base = tip ? await baseOf(tree, tip, main) : undefined
  const ahead = tip && main ? Number(await git(tree.root, ['rev-list', '--count', `${main}..${tip}`])) || 0 : 0
  return {
    branch: tree.branch, path: tree.path, removed: Boolean(tree.removed), ...(tip ? { tip } : {}),
    // A branch that never moved has no work of its own to be merged.
    merged: Boolean(tip && base && tip !== base) && await merged(tree, tip!),
    ahead,
    changes: tip && base ? await changesOf(tree.root, base, tip) : { files: [], added: 0, removed: 0 },
    ...(gone ? { problem: `${gone}, which it started from, is gone from ${tree.root}: what it's ahead of and whether it's merged can't be told` } : {}),
  }
}

/**
 * Whether `commit` is merged: reachable from the worktree's main branch (the ref it started from, or the branch its
 * main checkout is on, or that branch's upstream: `mainOf`); or it's the commit said merged elsewhere (`merged`, see
 * `MERGED`), or comes before it: a squash or rebase merge leaves no trace of the branch's own commits in the main branch.
 * Not while the ref it started from is gone: nothing says it's merged then.
 */
async function merged(tree: Pick<Worktree, 'root' | 'onto' | 'merged'>, commit: string) {
  const { root, merged: elsewhere } = tree
  if (elsewhere && await isAncestor(root, commit, elsewhere)) return true
  const { main, upstream: followed } = await mainOf(tree)
  if (!main) return false
  const upstream = followed ? await git(root, ['rev-parse', '-q', '--verify', `${main}@{upstream}`]).catch(orNo('')) : ''
  for (const into of [main, upstream].filter(Boolean)) {
    if (await isAncestor(root, commit, into)) return true
  }
  return false
}

/**
 * Worktrees for threads: kept in `<dataDir>/worktrees/<project id>/<slug>` for a thread in a project (two repositories
 * of the same folder name apart), else `<dataDir>/worktrees/<repo>/<slug>`; on branch `<appId>/<slug>`.
 */
export default defineDaemonExtension({
  ...about,
  setup(superego) {
    const folder = join(superego.dataDir, 'worktrees')
    const state = superego.state<Worktree>()
    const { signal } = superego
    /** What it does in the background (deleting, sweeping up), waited for at teardown: it stops between steps. */
    const going = new Set<Promise<void>>()
    const background = (work: Promise<unknown>) => {
      const done: Promise<void> = work.then(() => {}, () => {}).finally(() => going.delete(done))
      going.add(done)
    }
    const sweep: Sweeper = (at) => background(sweepRemoved(at, signal))
    superego.facts<Worktree>(({ state }) => state)
    superego.thread({
      // Asked for by the thread, or its profile (both in `options`).
      async starting(draft) {
        const asked = draft.options.worktrees
        const onto = typeof asked === 'object' && asked !== null && !Array.isArray(asked) && typeof asked.base === 'string' ? asked.base.trim() : undefined
        if (!draft.checkout || (asked !== true && !onto)) return
        // From a ref asked for: one that isn't there is refused, never started from HEAD instead.
        const from = onto && !onto.startsWith('-') ? await git(draft.checkout.top, ['rev-parse', '-q', '--verify', `${onto}^{commit}`]).catch(orNo('')) : undefined
        if (onto !== undefined && !from) throw new RpcError('not_found', `No ${onto} in ${draft.checkout.root} to start a worktree from`)
        const name = `${slugOf(draft.title || (draft.prompt ? titleOf(draft.prompt) : ''))}-${randomUUID().slice(0, 6)}`
        const path = join(folder, draft.project?.id ?? basename(draft.checkout.root), name)
        const branch = `${superego.app.id}/${name}`
        await mkdir(dirname(path), { recursive: true })
        // In a repository with no commit to start from, it works in the checkout.
        const base = from ?? await git(draft.checkout.top, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).catch(() => '')
        const added = base && await git(draft.checkout.top, ['worktree', 'add', '-q', '-b', branch, path, base]).then(() => true, (error: Error) => {
          if (onto) throw new RpcError('invalid', `Couldn't add a worktree from ${onto}: ${error.message}`)
          return false
        })
        if (!added) return
        // git gives real paths; so must the folder be, to find where in the checkout it is.
        const below = relative(draft.checkout.top, await realpath(draft.cwd))
        return { cwd: below ? join(path, below) : path, state: { path, branch, root: draft.checkout.root, base, ...(onto ? { onto } : {}) } }
      },
      // Not made after all (a later hook refused): the worktree and its branch go, as if never added.
      async abandoned(draft, made) {
        const tree = made as Worktree | undefined
        if (!tree || !draft.checkout) return
        await git(draft.checkout.top, ['worktree', 'remove', '--force', tree.path]).catch(() => plainFs.rm(tree.path, { recursive: true, force: true }))
        await git(draft.checkout.top, ['worktree', 'prune']).catch(() => {})
        await git(draft.checkout.top, ['branch', '-D', tree.branch]).catch(() => {})
      },
      // What its run left uncommitted, counted as it ends: written only when the count changed.
      async turnEnd(thread) {
        const tree = await state.get(thread.id)
        if (!tree || tree.removed) return
        const status = await git(tree.path, ['status', '--porcelain']).catch((error: Error) => {
          console.error(`worktrees: reading what's uncommitted in ${tree.path} failed:`, error.message)
          return undefined
        })
        if (status === undefined) return
        const dirty = status ? status.split('\n').length : 0
        if (dirty === (tree.dirty ?? 0)) return
        await state.update(thread.id, (now) => {
          if (!now) return now
          const { dirty: _was, ...rest } = now
          return dirty ? { ...rest, dirty } : rest
        })
      },
      // Gone with the thread when nothing in it is uncommitted; its branch too once merged, its tip kept to come back to.
      async archived(thread) {
        const tree = await state.get(thread.id)
        if (!tree || tree.removed) return
        const exists = await stat(tree.path).then(() => true, () => false)
        const clean = exists && (await git(tree.path, ['status', '--porcelain']).catch(() => 'unknown')) === ''
        // Said, in a line, in what archiving answers (thread_archive tells the agent).
        if (exists && !(clean && await removeWorktree(tree.path, tree.root, sweep))) {
          return { note: clean ? `Kept the worktree ${tree.path}: it couldn't be removed.` : `Kept the worktree ${tree.path}: it has uncommitted changes.` }
        }
        // Deleted by hand, it's still git's until pruned, and so is its branch.
        if (!exists) await git(tree.root, ['worktree', 'prune']).catch(() => {})
        const branch = await settleBranch(thread.id, { ...tree, removed: true })
        return { note: `${exists ? `Removed the worktree ${tree.path}` : `Its worktree ${tree.path} was already gone`}; ${branch}.` }
      },
      // Back, on the branch it left: made again at the tip it had, if archiving deleted it.
      async unarchiving(thread) {
        const tree = await state.get(thread.id)
        if (!tree?.removed) return
        // Its main checkout gone, there's nothing to put it back from: it comes back without.
        const { root } = tree
        if (!await git(root, ['rev-parse', '--git-dir']).then(() => true, () => false)) return
        await mkdir(dirname(tree.path), { recursive: true })
        // Pruned first, in case a process ended before letting go of it (see removeWorktree).
        await git(root, ['worktree', 'prune']).catch(() => {})
        const restore = (error: Error) => { throw new RpcError('invalid', `Couldn't restore its worktree: ${error.message}`) }
        if (tree.commit && !await tipOf(root, tree.branch)) await git(root, ['branch', tree.branch, tree.commit]).catch(restore)
        await git(root, ['worktree', 'add', '-q', tree.path, tree.branch]).catch(restore)
        await state.set(thread.id, { path: tree.path, branch: tree.branch, root, ...(tree.base ? { base: tree.base } : {}), ...(tree.onto ? { onto: tree.onto } : {}) })
      },
    })

    /**
     * The branch of a thread whose worktree archiving removed: its tip kept with the thread first, then deleted if
     * merged, kept if not (someone's unfinished work). What became of it, as archiving's note says it.
     */
    async function settleBranch(id: string, tree: Worktree) {
      const tip = await tipOf(tree.root, tree.branch)
      const next = tip ? { ...tree, commit: tip } : tree
      // Written only when changed: the sweep comes here for every archived thread with its branch, each start.
      if (JSON.stringify(next) !== JSON.stringify(await state.get(id))) await state.set(id, next)
      if (!tip) return `branch ${tree.branch} already gone`
      if (!await merged(tree, tip)) return `branch ${tree.branch} kept: not merged`
      // git refuses one checked out in another worktree.
      const gone = await git(tree.root, ['branch', '-D', tree.branch]).then(() => true, (error: Error) => {
        console.error(`worktrees: deleting branch ${tree.branch} failed:`, error.message)
        return false
      })
      return gone ? `branch ${tree.branch} deleted (merged)` : `branch ${tree.branch} kept: it couldn't be deleted`
    }

    // Merged elsewhere (a pull request squashed on a forge): said by the extension that knows, kept with the thread for
    // archiving to go by. An archived thread whose branch was kept has it settled now.
    // Only an extension's word (GitHub's, for a pull request GitHub says merged at that head): an agent's shell or the
    // command line could otherwise say a branch's own tip is merged and have unmerged work deleted. Nothing here can
    // check it: a squash merge leaves no trace of the branch in the main branch, and the forge has usually deleted the
    // branch it pushed (pruned from the remote's refs here too).
    superego.action(defineAction({
      id: MERGED, title: "Say a thread's branch was merged", expose: [],
      description: "Say a commit of a thread's branch was merged elsewhere (a pull request squashed or rebased on GitHub, which leaves the branch looking unmerged): archiving then deletes the branch when its tip is that commit or comes before it. Extensions only.",
      params: obj({ thread: str(), commit: str({ pattern: '^[0-9a-f]{7,64}$' }) }),
      async run({ thread: id, commit }, context) {
        if (!context.by) throw new RpcError('forbidden', `Only an extension may say a thread's branch was merged (${MERGED}), not the command line, a window or a thread.`)
        const tree = await state.get(id)
        if (!tree) throw new RpcError('not_found', `Thread ${id} has no worktree of its own`)
        if (tree.merged !== commit) await state.set(id, { ...tree, merged: commit })
        if (tree.removed && await tipOf(tree.root, tree.branch)) return { branch: await settleBranch(id, { ...tree, merged: commit }) }
        return {}
      },
    }))

    // A thread's worktree as it stands, for an extension that keeps an eye on threads (an orchestrator's board): null
    // for a thread with none of its own.
    superego.method(STATUS, async ({ thread }) => {
      const tree = await state.get(thread)
      return tree ? await statusOf(tree) : null
    }, { params: obj({ thread: str() }) })

    /**
     * As the daemon starts: what archiving left half done (the daemon ended mid-way), finished. Leftover folders
     * deleted, and the merged branches of archived threads whose worktree is removed deleted.
     */
    async function sweepUp() {
      await sweepAll(folder, signal)
      for (const thread of await superego.threads.list({ archived: true })) {
        if (signal.aborted) return
        const tree = await state.get(thread.id)
        if (!tree?.removed || !await git(tree.root, ['rev-parse', '--git-dir']).then(() => true, () => false)) continue
        if (await tipOf(tree.root, tree.branch)) await settleBranch(thread.id, tree)
      }
    }
    background(sweepUp().catch((error: unknown) => { if (!signal.aborted) console.error('worktrees: sweeping up after archived threads failed:', error) }))
    return async () => { while (going.size) await Promise.all(going) }
  },
})
