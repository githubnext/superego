// In-thread model and thinking controls in the composer footer: switch model or effort within the thread's current
// agent kind (Superego, Claude Agent, Antigravity) without changing agent kind, machine defaults, or the draft.
import { useCallback, useEffect, useRef, useState } from 'react'
import { isStart, nearestThinking, type ModelCatalog, type ThreadInfo } from '@superegotools/protocol'
import { CaretDownIcon, Menu } from '@superegotools/ui'
import { isReadable } from './machine-state.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import { has, machine as client } from './client.ts'
import { ModelPicker, withFavourites } from './model-picker.tsx'
import { useRegistry } from './registry.tsx'
import { pickedAs } from './start-back.ts'
import { findCatalogModel } from './start-how.tsx'

export type ThreadModelView = {
  /** Agent kind filter for ModelPicker: `{ only }` for external agent threads, undefined for native Superego threads. */
  agents: { only: string } | undefined
  /** Current per-thread model override (`provider/model` or `<kind>/<model>`), or null when inheriting default. */
  model: string | null
  /** Current per-thread thinking override, or null when inheriting default. */
  thinking: string | null
  /** Label for the Default option inside the model menu. */
  nullLabel: string
  /** Compact label on the model chip when `model` is null. */
  nullShown: string
  /** Fallback text before the catalog loads. */
  placeholder: string
  /** Real thinking/effort levels supported by the thread's effective model (empty hides the thinking control). */
  levels: readonly string[]
  /** Nearest machine default thinking level for the effective model, shown as hint on Default. */
  defaultThinking: string | undefined
  /** Compact thinking value shown on the thinking chip. */
  thinkingShown: string
}

/**
 * Derive the compact model/thinking control state for an existing thread from its `ThreadInfo` and machine catalog.
 * Only exposes thinking levels actually supported by the thread's effective model within its current agent kind.
 */
export function threadModelView(thread: ThreadInfo, catalog: ModelCatalog | undefined): ThreadModelView {
  const kind = thread.agent?.kind
  const model = thread.chosen?.model ?? null
  const thinking = thread.chosen?.thinking ?? null

  if (kind) {
    const kindMenu = catalog?.agents?.find((a) => a.kind === kind)
    const active = model ? kindMenu?.models.find((m) => m.value === model) : undefined
    const levels = kindMenu?.unavailable ? [] : (active?.thinking ?? [])
    const defaultThinking = catalog?.default.thinking && levels.length ? nearestThinking(catalog.default.thinking, levels) : undefined
    const fallback = thread.model ?? thread.agent!.title
    return {
      agents: { only: kind },
      model,
      thinking,
      nullLabel: 'Default',
      nullShown: fallback,
      placeholder: fallback,
      levels,
      defaultThinking,
      thinkingShown: thinking ?? thread.thinking ?? defaultThinking ?? 'default',
    }
  }

  const effectiveValue = model ?? (thread.provider && thread.model ? `${thread.provider}/${thread.model}` : catalog?.default.model)
  const effectiveEntry = effectiveValue ? catalog?.models.find((m) => m.value === effectiveValue) : undefined
  const defaultEntry = catalog?.default.model ? catalog.models.find((m) => m.value === catalog.default.model) : undefined
  const levels = effectiveEntry?.thinking ?? []
  const defaultThinking = catalog?.default.thinking && levels.length ? nearestThinking(catalog.default.thinking, levels) : undefined
  return {
    agents: undefined,
    model,
    thinking,
    nullLabel: defaultEntry ? `Default · ${defaultEntry.label}` : 'Default',
    nullShown: effectiveEntry?.label ?? thread.model ?? defaultEntry?.label ?? 'Default',
    placeholder: thread.model ?? 'Model',
    levels,
    defaultThinking,
    thinkingShown: thinking ?? thread.thinking ?? defaultThinking ?? 'default',
  }
}

/**
 * A start's: what it was asked for with, not to be changed any more. The default is its machine's to say once it's up;
 * what's picked goes by the name it was picked by, else (another device's) as this computer has it, else its id.
 */
function StartModel({ thread, catalog }: { thread: ThreadInfo; catalog: ModelCatalog | undefined }) {
  const { model, thinking } = thread.chosen ?? {}
  const chip = (label: string, shown: string) => (
    <button type="button" className="superego-button superego-button--ghost dock__action start-chip" aria-label={label} disabled><span className="start-chip__text">{shown}</span></button>
  )
  return <>
    {chip('Model', model ? pickedAs(thread.id, model) ?? findCatalogModel(catalog, model)?.entry.label ?? model.slice(model.indexOf('/') + 1) : 'Default model')}
    {thinking && chip('Thinking', `${thinking} thinking`)}
  </>
}

/**
 * Compact model and thinking chips for an already-created thread's composer footer.
 * Hidden on older daemons without `thread-model` and on extension-owned/hidden threads.
 */
export function ThreadModelChips({ machine, thread, busy, disabled, onError, onClearError }: {
  machine: MachineEntry
  thread: ThreadInfo
  busy: boolean
  disabled?: boolean
  onError(message: string): void
  onClearError?(): void
}) {
  const dispatch = useRegistry().router.dispatch
  const supported = !thread.hidden && !thread.owner && has(machine, 'thread-model')
  const [catalog, setCatalog] = useState<ModelCatalog>()
  const [saving, setSaving] = useState(false)
  const refreshSeq = useRef(0)
  const mounted = useRef(true)
  const catalogError = useRef(false)
  const applyError = useRef(false)
  const prevState = useRef(machine.state)
  const callbacks = useRef({ onError, onClearError })
  callbacks.current = { onError, onClearError }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      refreshSeq.current++
    }
  }, [])

  const refresh = useCallback(({ clearApplyError = false }: { clearApplyError?: boolean } = {}) => {
    if (!supported || !isReadable(machine)) return
    const seq = ++refreshSeq.current
    client(machine.id).call('agent.models', {}).then((next) => {
      if (!mounted.current || seq !== refreshSeq.current) return
      setCatalog(next)
      if (catalogError.current || (clearApplyError && applyError.current)) {
        catalogError.current = false
        if (clearApplyError) applyError.current = false
        callbacks.current.onClearError?.()
      }
    }, (error: Error) => {
      console.error(`Listing ${machine.id}'s models failed`, error)
      if (!mounted.current || seq !== refreshSeq.current) return
      catalogError.current = true
      callbacks.current.onError(`Couldn't list models: ${error.message}`)
    })
  }, [supported, machine.id, machine.state, thread.agent?.kind])

  useEffect(() => {
    const reconnected = prevState.current !== 'connected' && machine.state === 'connected'
    prevState.current = machine.state
    setCatalog(undefined)
    refresh({ clearApplyError: reconnected })
    return () => { refreshSeq.current++ }
  }, [refresh, machine.state])

  if (!supported) return null
  if (isStart(thread.id)) return <StartModel thread={thread} catalog={catalog} />

  const view = threadModelView(thread, catalog)
  const locked = Boolean(disabled || busy || saving)

  const apply = async (change: { model?: string | null; thinking?: string | null }) => {
    setSaving(true)
    applyError.current = false
    catalogError.current = false
    onClearError?.()
    try {
      await dispatch('thread.setModel', { thread: thread.id, ...change }, { machine: machine.id, source: 'composer' })
    } catch (error) {
      console.error('Changing thread model settings failed', error)
      applyError.current = true
      onError(error instanceof Error ? error.message : String(error))
      refresh()
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  const pickModel = (next: string | null) => {
    if (next === view.model) return
    void apply({ model: next })
  }

  const pickThinking = (next: string | null) => {
    if (next === view.thinking) return
    void apply({ thinking: next })
  }

  const star = view.agents ? undefined : (next: string[]) => {
    if (!catalog) return
    const previous = catalog
    setCatalog(withFavourites(catalog, next))
    void dispatch('settings.set', { key: 'agent.favourites', value: next }, { machine: machine.id, source: 'composer' })
      .then(() => client(machine.id).call('agent.models', {}))
      .then(setCatalog, (error: Error) => {
        console.error('Starring a model failed', error)
        setCatalog(previous)
        onError(`Couldn't star it: ${error.message}`)
      })
  }

  return (
    <>
      <ModelPicker chip side="top" showBadge={false} label="Model" catalog={catalog} value={view.model}
        nullLabel={view.nullLabel} nullShown={view.nullShown} placeholder={view.placeholder}
        {...(view.agents ? { agents: view.agents } : {})}
        {...(machine.id === 'local' ? {} : { where: `on ${machine.label}` })}
        disabled={locked} onChange={pickModel} {...(star ? { onStar: star } : {})} />
      {catalog && view.levels.length > 0 && (
        <Menu.Root>
          <Menu.Trigger className="superego-button superego-button--ghost dock__action start-chip" aria-label="Thinking" disabled={locked}>
            <span className="start-chip__text">{view.thinkingShown} thinking</span>
            <CaretDownIcon size={9} aria-hidden />
          </Menu.Trigger>
          <Menu.Popup side="top" align="start">
            <Menu.Group>
              <Menu.GroupLabel>Thinking</Menu.GroupLabel>
              <Menu.RadioGroup value={view.thinking ?? ''} onValueChange={(value: string) => pickThinking(value || null)}>
                <Menu.RadioItem value="" closeOnClick hint={view.defaultThinking}>Default</Menu.RadioItem>
                {view.levels.map((level) => <Menu.RadioItem key={level} value={level} closeOnClick>{level}</Menu.RadioItem>)}
              </Menu.RadioGroup>
            </Menu.Group>
          </Menu.Popup>
        </Menu.Root>
      )}
    </>
  )
}
