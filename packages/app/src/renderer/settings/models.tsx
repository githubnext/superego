// Settings → a machine → Favourite models: the favourite models, which every model menu lists first. Dragged
// (or moved with ⌥↑ and ⌥↓ on the handle) into their order, unstarred, and added from a model menu.
import { useEffect, useState } from 'react'
import type { ModelCatalog, SectionInfo } from '@superego/protocol'
import { DotsSixVerticalIcon, IconButton, XIcon } from '@superego/ui'
import { useMethod } from '../client.ts'
import { ModelPicker, withFavourites } from '../model-picker.tsx'
import { keyLabel } from '../keys.ts'
import { useRegistry } from '../registry.tsx'

type Favourite = NonNullable<ModelCatalog['favourites']>[number]

export function ModelFavourites({ target, section }: { target: string; section: SectionInfo }) {
  const dispatch = useRegistry().router.dispatch
  const given = ((section.data as { favourites?: Favourite[] } | null)?.favourites) ?? []
  // Shown in the new order at once, until the daemon's comes back.
  const [order, setOrder] = useState<Favourite[]>()
  const favourites = order ?? given
  // What the daemon says, by what it says rather than by which object says it: a snapshot of another section's change
  // isn't a change here.
  const said = JSON.stringify(section.data ?? null)
  useEffect(() => setOrder(undefined), [said])
  const [error, setError] = useState<string>()
  const [dragging, setDragging] = useState<number>()
  const [over, setOver] = useState<number>()

  // The models to add from: listed once, and again as the favourites change (a provider signed in or out, say); the
  // last list shown at once as it's drawn again (useMethod keeps it), not Loading… until it's asked afresh.
  const models = useMethod<ModelCatalog>(target, 'agent.models', {}, { refresh: said })
  const catalog = models.data
  const unlisted = models.error && !catalog ? `Couldn't list the models: ${models.error.message}` : undefined

  const save = (next: Favourite[]) => {
    setOrder(next)
    setError(undefined)
    dispatch('settings.set', { key: 'agent.favourites', value: next.map((f) => f.value) }, { machine: target, source: 'settings' }).catch((e: Error) => {
      console.error('Saving the favourites failed', e)
      setOrder(undefined)
      setError(`Couldn't save the favourites: ${e.message}`)
    })
  }
  const move = (from: number, to: number) => {
    if (to < 0 || to >= favourites.length || from === to) return
    const next = [...favourites]
    next.splice(to, 0, ...next.splice(from, 1))
    save(next)
  }

  return (
    <div className="favourites">
      {favourites.length > 0 && <div className="settings-card">{favourites.map((favourite, i) => (
        <div key={favourite.value} className={`favourite ${favourite.unavailable ? 'is-unavailable' : ''} ${dragging === i ? 'is-dragging' : ''} ${over === i && dragging !== i ? 'is-over' : ''}`}
          draggable onDragStart={(e) => { setDragging(i); e.dataTransfer.effectAllowed = 'move' }}
          onDragOver={(e) => { if (dragging === undefined) return; e.preventDefault(); setOver(i) }}
          onDragEnd={() => { setDragging(undefined); setOver(undefined) }}
          onDrop={(e) => { e.preventDefault(); if (dragging !== undefined) move(dragging, i); setDragging(undefined); setOver(undefined) }}>
          <button type="button" className="favourite__grip" aria-label={`Move ${favourite.label} (${keyLabel('alt+arrowup')} ${keyLabel('alt+arrowdown')})`}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
              e.preventDefault()
              move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
            }}>
            <DotsSixVerticalIcon />
          </button>
          <div className="favourite__name">
            {favourite.label}
            <span className="settings__note"> · {favourite.unavailable ?? favourite.group}</span>
          </div>
          <IconButton label={`Unstar ${favourite.label}`} onClick={() => save(favourites.filter((f) => f.value !== favourite.value))}><XIcon /></IconButton>
        </div>
      ))}</div>}
      <div className="favourites__add">
        <ModelPicker label="Add a favourite" catalog={catalog && { ...catalog, favourites }} value={null}
          placeholder={catalog ? 'Add a favourite…' : unlisted ? 'Unavailable' : 'Loading…'}
          onChange={(value) => { if (value && catalog) save(withFavourites({ ...catalog, favourites }, [...new Set([...favourites.map((f) => f.value), value])]).favourites!) }}
          onStar={(next) => { if (catalog) save(withFavourites({ ...catalog, favourites }, next).favourites!) }} />
      </div>
      {(error ?? unlisted) && <div className="setting__error">{error ?? unlisted}</div>}
    </div>
  )
}
