// A list of models in the user's order, as Settings keeps one: the favourite models (models.tsx), Canvas's image models.
// Dragged (or moved with ⌥↑ and ⌥↓ on the handle) into their order, taken out, and added from a model menu
// (ModelPicker) of the catalog's models, the list's own starred in it. Shown in its new order at once, until what's
// saved comes back; a save that fails puts it back, and says so.
import { useEffect, useState, type ReactNode } from 'react'
import type { ModelCatalog } from '@superegotools/protocol'
import { DotsSixVerticalIcon, IconButton, XIcon } from '@superegotools/ui'
import { ModelPicker, withFavourites } from '../model-picker.tsx'
import { keyLabel } from '../keys.ts'

export type ListedModel = NonNullable<ModelCatalog['favourites']>[number]

export function ModelList({ given, catalog, unlisted, onSave, words, note }: {
  /** The list as it's kept. */
  given: ListedModel[]
  /** The models to add from; undefined while they're listed. */
  catalog: ModelCatalog | undefined
  /** Why the models to add from couldn't be listed. */
  unlisted?: string | undefined
  /** Keep the list (its values, in order): it's put back, and why said, if this fails. */
  onSave(values: string[]): Promise<unknown>
  /**
   * What things are called: the picker's ("Add a favourite…"), what it saves ("the favourites"), taking one out
   * ("Unstar"), and the list's group in the picker ("Favourites", unless said).
   */
  words: { add: string; saved: string; remove: string; group?: string }
  /** Beside a model's name, in place of its group: "the default". */
  note?(model: ListedModel): ReactNode
}) {
  const [order, setOrder] = useState<ListedModel[]>()
  const models = order ?? given
  // What's kept, by what it says rather than which object says it: the same list again isn't a change.
  const said = JSON.stringify(given)
  useEffect(() => setOrder(undefined), [said])
  const [error, setError] = useState<string>()
  const [dragging, setDragging] = useState<number>()
  const [over, setOver] = useState<number>()

  const save = (next: ListedModel[]) => {
    setOrder(next)
    setError(undefined)
    onSave(next.map((m) => m.value)).catch((e: Error) => {
      console.error(`Saving ${words.saved} failed`, e)
      setOrder(undefined)
      setError(`Couldn't save ${words.saved}: ${e.message}`)
    })
  }
  const move = (from: number, to: number) => {
    if (to < 0 || to >= models.length || from === to) return
    const next = [...models]
    next.splice(to, 0, ...next.splice(from, 1))
    save(next)
  }
  const add = (values: string[]) => { if (catalog) save(withFavourites({ ...catalog, favourites: models }, values).favourites!) }

  return (
    <div className="favourites">
      {models.length > 0 && <div className="settings-card">{models.map((model, i) => (
        <div key={model.value} className={`favourite ${model.unavailable ? 'is-unavailable' : ''} ${dragging === i ? 'is-dragging' : ''} ${over === i && dragging !== i ? 'is-over' : ''}`}
          draggable onDragStart={(e) => { setDragging(i); e.dataTransfer.effectAllowed = 'move' }}
          onDragOver={(e) => { if (dragging === undefined) return; e.preventDefault(); setOver(i) }}
          onDragEnd={() => { setDragging(undefined); setOver(undefined) }}
          onDrop={(e) => { e.preventDefault(); if (dragging !== undefined) move(dragging, i); setDragging(undefined); setOver(undefined) }}>
          <button type="button" className="favourite__grip" aria-label={`Move ${model.label} (${keyLabel('alt+arrowup')} ${keyLabel('alt+arrowdown')})`}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
              e.preventDefault()
              move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
            }}>
            <DotsSixVerticalIcon />
          </button>
          <div className="favourite__name">
            {model.label}
            <span className="settings__note"> · {model.unavailable ?? model.group}{note?.(model)}</span>
          </div>
          <IconButton label={`${words.remove} ${model.label}`} onClick={() => save(models.filter((m) => m.value !== model.value))}><XIcon /></IconButton>
        </div>
      ))}</div>}
      <div className="favourites__add">
        <ModelPicker label={words.add.replace(/…$/, '')} starred={words.group} catalog={catalog && { ...catalog, favourites: models }} value={null}
          placeholder={catalog ? words.add : unlisted ? 'Unavailable' : 'Loading…'}
          onChange={(value) => { if (value) add([...new Set([...models.map((m) => m.value), value])]) }}
          onStar={add} />
      </div>
      {(error ?? unlisted) && <div className="setting__error">{error ?? unlisted}</div>}
    </div>
  )
}
