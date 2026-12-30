// What the extension host reports: what each extension here is and does (`extension.inspect`, `superego extensions`),
// and the ones a thread doesn't have, and why (`leftOut`), for the user and its agent.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { EXTENSION_API, manifestOf, type ExtensionAbout, type ExtensionReport, type ExtensionsReport } from '@superegotools/protocol'
import type { AgentChoice } from './extension.ts'
import { isReady, type ExtensionRecord } from './extension-records.ts'
import type { Host, ThreadMeta } from './host.ts'
import type { ProfileHost } from './profile-host.ts'
import type { LoadedProfile } from './profiles.ts'
import type { Threads } from './threads.ts'

export function createExtensionReports(
  host: Pick<Host, 'options' | 'settings' | 'values' | 'mounted'>,
  later: { profiles(): ProfileHost; threads(): Threads },
  deps: {
    records: ReadonlyMap<string, ExtensionRecord>
    failures: ReadonlyMap<string, ExtensionReport>
    problems: ReadonlyMap<string, string[]>
    /** Every window's word on an extension (by name) or a profile (by folder). */
    fromWindows(of: 'extensions' | 'profiles', key: string): string[]
    extensionDir(name: string): string
    switchable(): ExtensionAbout[]
    failedAbouts(): (ExtensionAbout & { failed: string })[]
    isOn(name: string): boolean
    switchedOff(): Set<string>
    /** The agent extensions chose for a thread (`agentFor`), and whose choice it is. */
    choiceOf(id: string, meta: ThreadMeta, profile: LoadedProfile | undefined): (AgentChoice & { by: string }) | undefined
  },
) {
  const { options, settings, values } = host
  const { records, failures, problems, fromWindows, extensionDir, switchable, failedAbouts, isOn, switchedOff, choiceOf } = deps

  /**
   * The extensions here a thread doesn't have, and why, in words for the user and its agent: switched off on this
   * machine, left out by its profile (by the one that says so, of those it extends), as it started, or by the extension
   * that chose its agent; or another profile's, not its own.
   */
  function leftOut(id: string, meta: ThreadMeta, profile: LoadedProfile | undefined): { extension: string; why: string }[] {
    const choice = choiceOf(id, meta, profile)
    const named = (dir: string) => later.profiles().all().find((p) => p.dir === dir)
    const left: { extension: string; why: string }[] = []
    for (const { name, required } of switchable()) {
      if (required) continue
      if (settings.get(`extensions.${name}`) === false) left.push({ extension: name, why: 'switched off on this machine (Settings → Extensions & MCP)' })
      else if (profile?.spec.without?.includes(name)) left.push({ extension: name, why: `left out by the profile ${profile.withoutFrom ?? `${profile.scope}:${profile.name}`} (its without)` })
      else if (meta.without?.includes(name)) left.push({ extension: name, why: 'left out as this thread started' })
      else if (choice?.without?.includes(name)) left.push({ extension: name, why: `${choice.by} chose an agent without it` })
    }
    for (const { name, failed } of failedAbouts()) {
      if (isOn(name)) left.push({ extension: name, why: `it failed to start on this machine (${failed}); the user can try it again in Settings → Extensions & MCP, on its row` })
    }
    for (const [name, record] of records) {
      if (record.kind !== 'daemon' || !record.profiles || (meta.profile && record.profiles.has(meta.profile.dir))) continue
      const owners = [...record.profiles].map((dir) => { const p = named(dir); return p ? `${p.scope}:${p.name}` : dir })
      left.push({ extension: name, why: `comes with the profile ${owners.join(', ')}; this thread's is ${meta.profile ? `${meta.profile.scope}:${meta.profile.name}` : 'none'}` })
    }
    return left
  }
  /** What a mounted thread doesn't have, and why (`leftOut`), as its agent is told; nothing for one not mounted. */
  function leftOutOf(id: string) {
    const meta = host.mounted.get(id)?.meta
    return meta ? leftOut(id, meta, later.profiles().loaded(meta)) : []
  }

  /** What each extension here is and does, and (given a thread) which don't take part in it and why: `extension.inspect`. */
  async function inspect(threadId?: string): Promise<ExtensionsReport> {
    const profiles = later.profiles()
    const off = switchedOff()
    const dirName = new Map(profiles.all().map((p) => [p.dir, `${p.scope}:${p.name}`]))
    const reports: ExtensionReport[] = []
    // The daemon halves, then those the windows declared.
    const ordered = [...records.values()].sort((a, b) => Number(a.kind === 'window') - Number(b.kind === 'window'))
    for (const record of ordered) {
      const { about } = record
      const name = about.name
      const said = [...problems.get(name) ?? [], ...fromWindows('extensions', name)]
      if (record.kind === 'window') {
        reports.push({
          ...manifestOf(about), ...(about.title ? { title: about.title } : {}), source: 'window', state: off.has(name) ? 'off' : 'set up', registered: {}, watches: [],
          ...(said.length ? { problems: said } : {}),
        })
        continue
      }
      const { source, file, profiles: dirs, registered, reads } = record
      reports.push({
        ...manifestOf(about), ...(about.title ? { title: about.title } : {}), ...(about.required ? { required: true } : {}),
        source, ...(file ? { file } : {}), ...(dirs ? { profiles: [...dirs].map((dir) => dirName.get(dir) ?? dir) } : {}),
        state: off.has(name) ? 'off' : 'set up', registered: Object.fromEntries(registered), watches: values.watchedUnder(name),
        ...(reads.methods.length || reads.values.length ? { reads } : {}),
        ...(said.length ? { problems: said } : {}),
        ...(existsSync(extensionDir(name)) ? { dir: extensionDir(name) } : {}),
      })
    }
    reports.push(...failures.values())
    // Folders of extensions not set up here now: a profile's not loaded yet, or one gone. The user's to delete.
    let names: string[] = []
    try { names = readdirSync(join(options.dataDir, 'extensions'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const folders = names.filter((name) => { const r = records.get(name); return !r || !isReady(r) }).sort().map((name) => ({ name, dir: extensionDir(name) }))
    const leftover = settings.leftoverSecrets()
    const report: ExtensionsReport = {
      api: EXTENSION_API,
      extensions: reports,
      profiles: [
        ...profiles.all().map((p) => {
          const said = [...p.problems, ...fromWindows('profiles', p.dir)]
          return { name: p.name, scope: p.scope, dir: p.dir, state: 'loaded' as const, ...(said.length ? { problems: said } : {}) }
        }),
        ...profiles.errors().map(({ ref, error }) => ({ name: ref.name, scope: ref.scope, dir: ref.dir, state: 'failed' as const, error })),
      ],
      ...(folders.length ? { folders } : {}),
      ...(leftover.length ? { secrets: leftover } : {}),
    }
    if (threadId === undefined) return report
    const { meta } = await later.threads().get(threadId)
    const profile = meta.profile ? await profiles.profileOf(meta.profile).catch(() => undefined) : undefined
    const without = leftOut(threadId, meta, profile)
    if (meta.profile && !profile) {
      const why = profiles.error(meta.profile.dir) ?? "it isn't loaded"
      without.push({ extension: `profile ${meta.profile.name}`, why: `none of its extensions: ${why}` })
    }
    return { ...report, thread: { id: threadId, ...(meta.profile ? { profile: `${meta.profile.scope}:${meta.profile.name}` } : {}), without } }
  }

  return { leftOutOf, inspect }
}
