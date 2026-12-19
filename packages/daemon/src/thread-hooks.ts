// Thread hook dispatch and profile rebinding: running extensions' lifecycle hooks in order, queuing turn/stop
// notifications per thread, and rebinding a thread whose profile folder moved out from under it.
import { RpcError, type Pane, type ThreadInfo } from '@superegotools/protocol'
import type { ExtensionHost } from './extension-host.ts'
import type { ArchiveNote, ArchiveNotes, ThreadStop } from './extension.ts'
import { clone, shortPath, type Host, type Mounted } from './host.ts'
import type { ProfileHost } from './profile-host.ts'
import { profileThere, relocated, whoseProfile, type ProfileRef } from './profiles.ts'
import { isArchived } from './thread-archive.ts'

/** A refusal from an extension's hook, as clients see it: its own `RpcError`, else `refused`, saying whose. */
export const hookRefusal = (owner: string, error: unknown) =>
  error instanceof RpcError ? error : new RpcError('refused', `${owner}: ${error instanceof Error ? error.message : String(error)}`)

/** Keep the line a hook said of what it did, under its extension's name. */
function noted(notes: ArchiveNotes, owner: string, said: unknown) {
  const note = (said as ArchiveNote | undefined)?.note
  if (typeof note === 'string' && note) notes[owner] = notes[owner] ? `${notes[owner]} ${note}` : note
}

export function createThreadHooks({
  host,
  extensions,
  profiles,
  get,
  info,
  updateMeta,
  note,
  rootOf,
}: {
  host: Pick<Host, 'options' | 'mounted' | 'profileSources'>
  extensions: ExtensionHost
  profiles: ProfileHost
  get(id: string): Promise<Mounted>
  info(id: string, m: Mounted): ThreadInfo
  updateMeta(id: string, edit: (meta: Mounted['meta']) => void): Promise<void>
  note(id: string, text: string): Promise<void>
  rootOf(m: Mounted): string
}) {
  const { options, mounted, profileSources } = host

  /** The extensions' hooks for a thread, in order: those it doesn't go without, a profile's for its own threads only. */
  const hooksOf = (id: string, m: Mounted) => {
    const without = extensions.withoutFor(id, m.meta)
    return extensions.hooksFor(without, m.meta)
  }

  /**
   * A thread's profile loaded, so its extensions' hooks are there for it (after a restart, a profile loads only once
   * one of its threads runs). One that no longer loads is logged, and its hooks are gone with it.
   */
  async function withProfile(id: string) {
    const profile = await rebound(id).catch(() => undefined)
    if (profile) await profiles.profileOf(profile).catch((error: Error) => console.error(`Profile ${profile.name}: ${error.message}`))
  }

  /**
   * A thread's profile where it is now. One whose folder was moved or deleted out from under it is looked for by name
   * where the thread could start one now (relocated: from its folder, then its project's): found, the thread runs that
   * one from now on, and says so in its transcript. Not found, it keeps the one it had (see profileFor).
   */
  async function rebound(id: string): Promise<ProfileRef | undefined> {
    const m = await get(id)
    const was = m.meta.profile
    // The app's own moves with every update of the app: it's the app's of that name wherever it is now, said nothing of.
    const app = was?.scope === 'app' ? relocated(was, [], profileSources.roots()) : undefined
    if (!was || (!app && profileThere(was))) return was
    const found = app ?? relocated(was, [m.meta.cwd, rootOf(m)], profileSources.roots())
    if (!found) return was
    await updateMeta(id, (meta) => { meta.profile = found })
    letGoOf(was)
    if (found.scope !== 'app' || was.scope !== 'app') {
      await note(id, `The ${was.name} profile is no longer at ${shortPath(was.dir)}: this thread runs ${whoseProfile(found, options.app.name)}, at ${shortPath(found.dir)}, from now on.`)
    }
    return found
  }

  /** A profile whose folder is gone, once no thread is bound to it: what it set up let go of, its failure forgotten. */
  function letGoOf(ref: ProfileRef) {
    if (profileThere(ref) || [...mounted.values()].some((m) => m.meta.profile?.dir === ref.dir)) return
    profiles.forget(ref.dir)
  }

  /** A thread's profile for a turn: rebound where it moved, else refused as gone, for the user to give it another. */
  async function profileFor(id: string): Promise<ProfileRef | undefined> {
    const ref = await rebound(id)
    if (ref && !profileThere(ref)) {
      throw new RpcError('profile_missing', `No profile ${ref.name} at ${ref.dir}, nor one of that name for this thread's folder`, {
        hint: `Give it another: ${options.app.id} do thread.setProfile --thread ${id} --profile <name> (or none, for the default)`,
      })
    }
    return ref
  }

  /**
   * Ask the hooks that may refuse (`archiving`, `unarchiving`): the first to throw stops it, with its error. Those whose
   * hook ran already, for `unarchiving`, are returned, to be told if it doesn't happen after all (`unarchiveAbandoned`);
   * a refusal tells them itself.
   */
  async function ask(hook: 'archiving' | 'unarchiving', id: string, notes: ArchiveNotes = {}) {
    const m = await get(id)
    const asked: ReturnType<typeof extensions.hooksFor> = []
    for (const owned of hooksOf(id, m)) {
      try {
        noted(notes, owned.owner, await owned.value[hook]?.(info(id, m)))
        if (owned.value[hook]) asked.push(owned)
      } catch (error) {
        if (hook === 'unarchiving') await abandonUnarchive(id, asked)
        throw hookRefusal(owned.owner, error)
      }
    }
    return asked
  }

  /** Tell the hooks whose `unarchiving` ran that the thread stays archived, in reverse: each undoes what it put back. */
  async function abandonUnarchive(id: string, asked: ReturnType<typeof extensions.hooksFor>) {
    const m = await get(id)
    for (const { value, owner } of [...asked].reverse()) {
      try {
        await value.unarchiveAbandoned?.(info(id, m))
      } catch (error) {
        console.error(`Extension ${owner}: unarchiveAbandoned of thread ${id} failed:`, error)
      }
    }
  }

  /** Tell the hooks what happened, in order: one that throws is logged, and the rest are told all the same. */
  async function tell(hook: 'started' | 'turnStart' | 'turnEnd' | 'blocked' | 'archived' | 'unarchived', id: string, as?: Partial<ThreadInfo>, notes: ArchiveNotes = {}) {
    const m = await get(id)
    for (const { value, owner } of hooksOf(id, m)) {
      try {
        // Each sees what the ones before it did (a worktree removed).
        noted(notes, owner, await value[hook]?.({ ...info(id, m), ...as }))
      } catch (error) {
        console.error(`Extension ${owner}: ${hook} of thread ${id} failed:`, error)
      }
    }
    return notes
  }

  /** Tell the hooks panes beside a thread closed (closed, or gone as it was cleared): one that throws is logged. */
  async function tellPaneClosed(id: string, panes: Pane[]) {
    if (!panes.length) return
    const m = await get(id)
    for (const { value, owner } of hooksOf(id, m)) {
      for (const pane of value.paneClosed ? panes : []) {
        try { await value.paneClosed!(info(id, m), pane) } catch (error) { console.error(`Extension ${owner}: paneClosed of thread ${id} failed:`, error) }
      }
    }
  }

  /**
   * Turns as the hooks hear them: in order for each thread, one after another, never holding up the run. A stop
   * (`stopped`) too, in turn: the run's end it brought may be told before or after it, as the thread's watch hears it.
   */
  const told = new Map<string, Promise<void>>()
  function tellLater(hook: 'turnStart' | 'turnEnd' | 'blocked', id: string): void
  function tellLater(hook: 'stopped', id: string, stop: ThreadStop): void
  function tellLater(hook: 'turnStart' | 'turnEnd' | 'blocked' | 'stopped', id: string, stop?: ThreadStop) {
    if (!extensions.hears(hook)) return
    const telling = async () => {
      if (hook !== 'stopped') return void await tell(hook, id)
      const m = await get(id)
      for (const { value, owner } of hooksOf(id, m)) {
        try { await value.stopped?.(info(id, m), clone(stop!)) } catch (error) { console.error(`Extension ${owner}: stopped of thread ${id} failed:`, error) }
      }
    }
    // tell() logs each hook's failure itself; a failure to reach the thread at all (gone meanwhile) leaves nothing to tell.
    const next = (told.get(id) ?? Promise.resolve()).then(telling).catch(() => {})
    told.set(id, next)
    void next.then(() => { if (told.get(id) === next) told.delete(id) })
  }

  /**
   * The threads that need the user now (an extension's `status`), so `blocked` is told once each time one comes to.
   * Status changes only when an extension says so (`invalidate`), so that's when it's looked at.
   */
  const needing = new Set<string>()
  function heedStatus() {
    for (const [id, m] of mounted) {
      const blocked = !isArchived(m.meta) && Boolean(extensions.blockedOf(id, extensions.withoutFor(id, m.meta), m.meta).blocked)
      if (blocked === needing.has(id)) continue
      if (blocked) { needing.add(id); tellLater('blocked', id) } else needing.delete(id)
    }
  }
  const forget = (id: string) => { needing.delete(id) }

  return {
    hooksOf, withProfile, rebound, letGoOf, profileFor, ask, abandonUnarchive, tell, tellPaneClosed, tellLater, heedStatus, forget,
  }
}
