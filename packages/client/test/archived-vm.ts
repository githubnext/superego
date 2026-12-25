// A VM with a repository of its own, for the tests of putting machines away (archives.test.ts, archives-asleep.test.ts):
// a box (owned-machines.ts) whose owner brings home what's there as a real one does, and may pack it as it goes to sleep.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Job } from '@superegotools/protocol'
import { box, type Home, type Owner, until, type Workspace } from './owned-machines.ts'

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

/** What an owner brings home of a VM's repository, as the real one does: asks about files, commits them, reports every tip but fetches only fix. */
export async function vm(w: Workspace, repo: string, extensions: Parameters<typeof box>[2] = []) {
  const b = await box(w, 'box', extensions)
  const there = join(w.dir, 'vm')
  execFileSync('git', ['clone', '-q', repo, there], { stdio: 'ignore' })
  git(there, 'checkout', '-q', '-b', 'fix')
  git(there, 'commit', '-q', '--allow-empty', '-m', 'the fix')
  const v = {
    b, there,
    /** Called at each point, to break or change something then. */
    at: {} as Partial<Record<'archive' | 'archived' | 'print' | 'printed' | 'start' | 'stop' | 'delete' | 'pack' | 'packed' | 'look' | 'paused' | 'slept', () => unknown>>,
    checkout: repo as string | undefined,
    /** What it says of the other repositories there. */
    others: [] as { checkout: string; commits: string[] }[],
    /** The machine itself: its Superego may be stopped while it runs. */
    up: true,
    archives: 0,
    /** Every sleep has its own number: whoever starts it and stops it again, it's another. */
    sleeps: 0,
    /** Something of the user's runs there, and could write to it as it's stopped. */
    busy: false,
    /** Stopped at its provider, by whoever. */
    pause() { if (!v.up) return; v.up = false; v.sleeps++ },
    dirty: () => git(there, 'status', '--porcelain'),
    print() {
      const files = v.dirty().split('\n').filter(Boolean).map((line) => line.slice(3))
      return createHash('sha256').update(git(there, 'for-each-ref')).update(git(there, 'rev-parse', 'HEAD')).update(JSON.stringify(files.map((f) => [f, readFileSync(join(there, f), 'utf8')]))).digest('hex')
    },
  }
  Object.assign(b.owner, {
    async look() { b.asked.push('look'); return b.gone ? 'gone' : v.up ? 'running' : 'stopped' },
    async start() { b.asked.push('start'); await v.at.start?.(); v.up = true; await b.start() },
    async stop() { b.asked.push('stop'); await v.at.stop?.(); v.pause(); await b.stop() },
    async delete() { b.asked.push('delete'); await v.at.delete?.(); await b.stop(); b.gone = true },
    async print(_machine: string, { last }: { last: boolean }) {
      b.asked.push(`print ${last}`)
      if (last) await b.stop()
      await v.at.print?.()
      const print = v.print()
      await v.at.printed?.()
      return print
    },
    async archive(_at: unknown, job: Parameters<typeof b.owner.archive>[1]) {
      v.archives++
      await v.at.archive?.()
      const files = v.dirty()
      if (files) {
        const items = files.split('\n').map((line) => line.slice(3))
        const choice = await job.ask({ id: `dirty:${v.print()}`, title: `Commit ${items.length} file${items.length === 1 ? '' : 's'} before archiving?`, items, dialog: true, choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them' }, { id: 'commit', label: 'Commit and archive' }] })
        if (choice === 'commit') { git(there, 'add', '-A'); git(there, 'commit', '-q', '-m', 'the rest') }
      }
      job.step('Bringing fix to this computer')
      const commits = [...new Set([...git(there, 'for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/tags').split('\n'), git(there, 'rev-parse', 'HEAD')])]
      // Fetch only the named refs here and in pack. Git otherwise follows tags even to
      // objects left by an earlier case that made the same commit in the same second.
      if (v.checkout) git(v.checkout, 'fetch', '-q', '--no-tags', there, 'fix:refs/heads/fix')
      const print = v.print()
      await v.at.archived?.()
      if (!v.checkout && await job.ask({ id: `nowhere:${print}`, title: 'These branches have nowhere to go here', items: ['fix'], dialog: true, choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them' }] }) !== 'delete') throw new Error('unreachable')
      return { print, checkouts: [...(v.checkout ? [{ checkout: v.checkout, commits }] : []), ...v.others], ended: { title: 'fix is on this computer', detail: '1 commit.', next: { cwd: repo } } }
    },
  } satisfies Partial<typeof b.owner>)
  return v
}

/** What a `packs` VM's owner packs: its print, what's not committed, and what must be here. */
type Pack = { print: string; files: string[]; commits: string[] }
const HELD = 'refs/superego/asleep'

/** Its owner packs it as it goes to sleep: every branch fetched here into refs of its own, its files not committed by name. */
export function packs(v: Vm, repo: string) {
  const { owner, asked } = v.b
  const awake = owner.archive
  return Object.assign(owner, {
    async pack(_at, { signal }) {
      asked.push('pack')
      await v.at.pack?.()
      signal.throwIfAborted()
      const commits = [...new Set([...git(v.there, 'for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/tags').split('\n'), git(v.there, 'rev-parse', 'HEAD')])]
      const pack: Pack = { print: v.print(), files: v.dirty().split('\n').filter(Boolean).map((line) => line.slice(3)), commits }
      git(repo, 'fetch', '-q', '--no-tags', v.there, `+refs/heads/*:${HELD}/*`)
      await v.at.packed?.()
      return pack
    },
    async stop(_machine, _call, pack) {
      asked.push(pack ? 'stop packed' : 'stop')
      await v.at.stop?.()
      await v.at.look?.()
      const same = pack !== undefined && v.up && !v.busy && v.print() === (pack as Pack).print
      const before = v.sleeps
      v.pause()
      await v.b.stop()
      await v.at.paused?.()
      return same && !v.up && v.sleeps === before + 1 ? { sleep: String(v.sleeps) } : undefined
    },
    async slept() { asked.push('slept'); await v.at.slept?.(); return v.up ? undefined : String(v.sleeps) },
    async archive(at, job, call) {
      if (at.pack === undefined) return awake(at, job, call)
      asked.push('archive packed')
      const { print, files, commits } = at.pack as Pack
      await v.at.archive?.()
      if (files.length) {
        const choice = await job.ask({ id: `dirty:${print}`, title: `Commit ${files.length} file${files.length === 1 ? '' : 's'} before archiving?`, items: files, dialog: true, choices: [{ id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: 'Delete them' }, { id: 'commit', label: 'Commit and archive' }] })
        if (choice === 'commit') return 'start'
      }
      job.step('Bringing fix to this computer')
      git(repo, 'branch', '-f', 'fix', `${HELD}/fix`)
      await v.at.archived?.()
      return { print, checkouts: [{ checkout: repo, commits }], ended: { title: 'fix is on this computer', detail: '1 commit.', next: { cwd: repo } } }
    },
  } satisfies Partial<Owner>)
}
export type Vm = Awaited<ReturnType<typeof vm>>

export const jobOf = (h: Home): Job | undefined => {
  const id = h.away.store.all<{ id: string }>('SELECT id FROM jobs')[0]?.id
  return id ? h.away.local.jobs.get(id) : undefined
}
export const answer = (h: Home, choice: string) => { const { id, token } = jobOf(h)!; return h.away.local.jobs.answer({ job: id, token, choice }) }
export const state = (h: Home, what: Job['state']) => until(() => jobOf(h)?.state === what, `the job to be ${what} (it's ${JSON.stringify(jobOf(h))})`)
export const over = async (h: Home, id: string, at = '') => {
  await until(() => !jobOf(h) && !h.away.machines.has(id), `it to be over ${at}`).catch((error: Error) => { throw new Error(`${error.message}: ${JSON.stringify([jobOf(h), h.away.machines.entry(id), h.away.store.all('SELECT * FROM archives')])}`) })
}
