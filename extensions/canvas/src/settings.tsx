// Settings → Models & Providers → Image models: the models Canvas makes images with, as the favourite models are kept
// (ModelList: in the user's order, added from a menu of what each signed-in provider offers), and the default among them
// (a model menu of the list). Until the list is changed it's the recommended models of the providers signed in; a
// provider that isn't says why, and its key goes in Providers, below, as every provider's does. Replicate runs any model
// there: one Canvas doesn't know is added by its `owner/name`, and asked with its prompt alone.
import { useState } from 'react'
import { Button, call, ModelList, ModelPicker, TextField, useDispatch, useMethod, type ListedModel, type SettingsComponentProps } from '@superegotools/app/ui'
import type { ModelCatalog } from '@superegotools/protocol'
import { IMAGE_PROVIDERS, MODEL_SETTING, MODELS_SETTING, bareName, modelRef, type ImageCatalog } from './shared.ts'

export function ImageModelsSettings({ target, section }: SettingsComponentProps) {
  const dispatch = useDispatch()
  const said = JSON.stringify(section.data ?? null)
  const asked = useMethod<ImageCatalog>(target, 'canvas.imageCatalog', {}, { refresh: said })
  const catalog = asked.data
  if (asked.error) console.error('canvas: listing the image models', asked.error)
  const unlisted = asked.error && !catalog ? `Couldn't list the image models: ${asked.error.message}` : undefined
  const set = (key: string, value: unknown) => dispatch('settings.set', { key, value }, { machine: target, source: 'settings' })

  const byId = new Map(catalog?.providers.flatMap((p) => p.models.map((m) => [m.id, m.label] as const)))
  const provider = (id: string) => catalog?.providers.find((p) => p.id === modelRef(id)?.provider)
  const listed = (id: string): ListedModel => {
    const p = provider(id)
    return {
      value: id, label: byId.get(id) ?? bareName(id), group: p?.name ?? id.split('/')[0]!,
      ...(p && !p.ready ? { unavailable: `${p.name}: not signed in` } : {}),
    }
  }
  const list = catalog?.list.map(listed) ?? []
  // The models to add: each signed-in provider's, by provider.
  const offered: ModelCatalog | undefined = catalog && {
    models: catalog.providers.filter((p) => p.ready).flatMap((p) => p.models.map((m) => ({ value: m.id, label: m.label, group: p.name, thinking: [] }))),
    default: { thinking: null },
  }
  // The default's menu: the list.
  const choices: ModelCatalog | undefined = catalog && { models: list.map((m) => ({ ...m, thinking: [] })), default: { thinking: null } }
  const automatic = catalog?.default ? listed(catalog.default).label : undefined

  return (
    <div className="canvas-settings">
      <div className="settings-card">
        <div className="setting">
          <div className="setting__label">
            <div>Default image model</div>
            <div className="settings__note">For new prompts; each prompt picks its own.</div>
          </div>
          <div className="setting__control">
            <ModelPicker label="Default image model" catalog={choices} value={catalog?.chosen && catalog.list.includes(catalog.chosen) ? catalog.chosen : null}
              nullLabel={`Automatic${automatic ? `: ${automatic}` : ''}`} nullShown={automatic ? `Automatic: ${automatic}` : 'Automatic'}
              placeholder={unlisted ? 'Unavailable' : 'Loading…'}
              onChange={(value) => void set(MODEL_SETTING, value).catch((e: Error) => console.error('canvas: setting the default image model', e))} />
          </div>
        </div>
      </div>
      {catalog?.recommended && list.length > 0 && <p className="settings__note">Recommended for the providers you're signed in to: change the list to make it yours.</p>}
      <ModelList given={list} catalog={offered} unlisted={unlisted} onSave={(values) => set(MODELS_SETTING, values)}
        words={{ add: 'Add an image model…', saved: 'the image models', remove: 'Remove', group: 'Image models' }}
        note={(m) => m.value === catalog?.default ? ' · the default' : null} />
      {catalog?.providers.some((p) => p.id === 'replicate' && p.ready) && (
        <ReplicateField target={target} onAdd={(id) => set(MODELS_SETTING, [...new Set([...catalog.list, id])])} />
      )}
      {catalog?.providers.map((p) => !p.ready || p.error ? (
        <p key={p.id} className={p.error ? 'setting__error' : 'settings__note'}>{IMAGE_PROVIDERS[p.id].name}: {p.error ?? p.why}</p>
      ) : null)}
    </div>
  )
}

/** Any model on Replicate, by its `owner/name` (or its page's address): checked to be there, then added to the list. */
function ReplicateField({ target, onAdd }: { target: string; onAdd(id: string): Promise<unknown> }) {
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const add = async () => {
    if (!model.trim() || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const { id } = await call<{ id: string }>(target, 'canvas.replicateModel', { model: model.trim() })
      await onAdd(id)
      setModel('')
    } catch (e) {
      console.error('canvas: adding a Replicate model', e)
      setError((e as Error).message)
    } finally { setBusy(false) }
  }
  return (
    <div className="canvas-settings__replicate">
      <form onSubmit={(e) => { e.preventDefault(); void add() }}>
        <TextField aria-label="A Replicate model" placeholder="Any Replicate model: owner/name" value={model} disabled={busy} onChange={(e) => setModel(e.target.value)} />
        <Button type="submit" disabled={busy || !model.trim()}>{busy ? 'Checking…' : 'Add'}</Button>
      </form>
      {error && <div className="setting__error superego-selectable">{error}</div>}
    </div>
  )
}
