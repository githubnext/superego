// The core's and the bundled daemon halves as the daemon starts them: one that fails is kept as failed (said on its
// row, its threads' agents told it's left out) and tried again (`extensions.retry`, or its switch turned on); and the
// switches Settings → Extensions & MCP lists for them all (`registerSwitches`, `extensions.preset`).
import { lit, obj, RpcError, str, union, type ExtensionAbout, type ExtensionReport } from '@superegotools/protocol'
import { aboutOf } from './extension-records.ts'
import { pickPreset, registerExtensionSettings, type ExtensionKey } from './extension-settings.ts'
import { defineAction, type DaemonExtension } from './extension.ts'
import type { Host } from './host.ts'

type Teardown = () => Promise<void>

export function createExtensionBuiltins(
  host: Pick<Host, 'settings' | 'router' | 'changed'>,
  deps: {
    setUpBuiltin(extension: DaemonExtension, source: 'core' | 'bundled'): Promise<Teardown>
    /** Those that failed to set up, by name or file: a setup's own error, or why it was refused. */
    failures: ReadonlyMap<string, ExtensionReport>
    /** The app's extensions set up here (the core's, bundled, installed, the windows'). */
    switchable(): ExtensionAbout[]
    problems: ReadonlyMap<string, string[]>
    keysOf(name: string): ExtensionKey[]
    invalidateMachineOff(): void
    announce(): void
    /** Whether an extension of this name is set up here. */
    isSetUp(name: string): boolean
    /** Whether an extension of this name is known here at all (set up, setting up, or a window's). */
    hasRecord(name: string): boolean
  },
) {
  const { settings, router, changed } = host
  const { setUpBuiltin, failures, switchable, problems, keysOf, invalidateMachineOff, announce, isSetUp, hasRecord } = deps
  /**
   * The core's and the bundled daemon halves that didn't set up (their setup threw or took too long, or they were
   * refused), by name: the daemon carries on without them. Each is said on its row in Settings → Extensions & MCP and in
   * `superego extensions`, its threads' agents are told it's left out, and it's tried again from its row
   * (`extensions.retry`) or as its switch is turned on; set up then, `keep` holds its teardown for the daemon's life.
   */
  const failedBuiltins = new Map<string, { extension: DaemonExtension; source: 'core' | 'bundled'; error: string; on: boolean; keep(teardown: Teardown): void; trying?: Promise<string | undefined> }>()
  const isOn = (name: string) => settings.get(`extensions.${name}`) !== false
  /**
   * Set up one of the core's or the bundled daemon halves for the daemon's life (`keep` takes its teardown): one that
   * fails is logged and kept as failed (`failedBuiltins`), the daemon going on without it. What went wrong, or
   * undefined once it's set up.
   */
  async function startBuiltin(extension: DaemonExtension, source: 'core' | 'bundled', keep: (teardown: Teardown) => void): Promise<string | undefined> {
    const name = extension.name
    try {
      keep(await setUpBuiltin(extension, source))
    } catch (error) {
      // What the user reads: its setup's own error (or why it was refused), not the log's wrapping.
      const said = failures.get(name)?.error ?? (error instanceof Error ? error.message : String(error))
      console.error(`Extension ${name} didn't set up, so the daemon carries on without it: ${said}`)
      const was = failedBuiltins.get(name)
      failedBuiltins.set(name, { extension, source, error: said, on: was?.on ?? isOn(name), keep })
      if (was?.error !== said) listChanged()
      return said
    }
    if (failedBuiltins.delete(name)) listChanged()
    return undefined
  }
  /** Try a failed half again, once at a time: what went wrong, or undefined once it's set up. */
  function retry(name: string) {
    const failed = failedBuiltins.get(name)
    if (!failed) return Promise.resolve(undefined)
    return failed.trying ??= startBuiltin(failed.extension, failed.source, failed.keep).finally(() => { failed.trying = undefined })
  }
  /** The failed halves not set up meanwhile, as Settings lists them: what each is, and what went wrong. */
  const failedAbouts = () => [...failedBuiltins.values()].filter(({ extension }) => !hasRecord(extension.name)).map(({ extension, error }) => ({ ...aboutOf(extension), failed: error }))
  /** The extensions Settings → Extensions & MCP lists: those set up, and those that failed to. */
  const listed = () => [...switchable(), ...failedAbouts()]
  /** The list changed (one failed, or set up after failing): its rows and switches registered again, clients told. */
  let switchesRegistered = false
  function listChanged() {
    if (switchesRegistered) registerSwitches()
    changed()
    announce()
  }
  router.register(defineAction({
    id: 'extensions.retry', title: "Try setting up an extension that didn't start again", expose: ['ui', 'cli'],
    description: "Set up again one of the app's extensions that failed to as the daemon started (its error on its row in Settings → Extensions & MCP), once what stopped it is fixed.",
    params: obj({ name: str() }),
    async run({ name }) {
      if (!failedBuiltins.has(name)) throw new RpcError('not_found', isSetUp(name) ? `Extension ${name} is set up already` : `No extension ${name} failed to set up here`)
      const error = await retry(name)
      if (error !== undefined) throw new RpcError('failed', `${failedBuiltins.get(name)?.extension.title ?? name} didn't start: ${error}`)
      return null
    },
  }))

  // Starting from a preset again: it, and none of the user's changes but to experimental extensions', which are apart.
  router.register(defineAction({
    id: 'extensions.preset', title: 'Start from a preset of extensions', expose: ['ui', 'cli'],
    description: 'Turn on the extensions `preset` has (core: the few a newcomer starts with; full: every one but the experimental), and undo every change to them made since. Experimental ones stay as they are.',
    params: obj({ preset: union([lit('core'), lit('full')]) }),
    async run({ preset }) { await pickPreset(settings, listed(), preset); return null },
  }))
  /** A switch in Settings for each optional extension: set again as windows declare more. */
  let unregisterSwitches = () => {}
  const registerSwitches = () => {
    unregisterSwitches()
    switchesRegistered = true
    unregisterSwitches = registerExtensionSettings(settings, listed(), (name) => problems.get(name) ?? [], keysOf)
  }
  // Turning one off changes what threads go without, and what this machine offers: clients are told both.
  let switches = ''
  const unlisten = settings.onChange(() => {
    invalidateMachineOff()
    // A failed one turned on again is tried again: what stopped it may be fixed. Failing again, it's said on its row.
    for (const [name, failed] of failedBuiltins) {
      const on = isOn(name)
      if (on && !failed.on) void retry(name)
      failed.on = on
    }
    const now = JSON.stringify(switchable().map(({ name }) => settings.get(`extensions.${name}`)))
    if (now === switches) return
    switches = now
    changed()
    announce()
  })


  return {
    startBuiltin, registerSwitches, failedAbouts, isOn,
    /** Whether a daemon half of this name failed to set up: its name kept for it to try again. */
    failed: (name: string) => failedBuiltins.has(name),
    /** The daemon closing: switches turned meanwhile change nothing. */
    close: () => unlisten(),
  }
}
