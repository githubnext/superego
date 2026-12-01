// The rail's buttons in the user's order, dragged into place (see rail-tabs.ts): a line shows where one dragged would
// land, and dropped, `move` says where it goes (before the button it's dropped above; at the end, below the last).
import { useState, type ReactNode } from 'react'
import { moveBefore, type RailItem } from './rail-tabs.ts'

export function RailColumn<V extends { id: string }>({ items, render, move }: {
  items: readonly RailItem<V>[]
  render(item: RailItem<V>): ReactNode
  move(id: string, before: string | undefined): void
}) {
  const [dragged, setDragged] = useState<string>()
  const [drop, setDrop] = useState<{ id: string; after: boolean }>()
  const done = () => { setDragged(undefined); setDrop(undefined) }
  const ids = items.map((item) => item.view.id)
  return <>{items.map((item, index) => {
    const id = item.view.id
    // Where it lands, dropped here: before this button, or before the next one other than itself (none: the end).
    const before = (after: boolean) => after ? ids.slice(index + 1).find((next) => next !== dragged) : id
    return (
      <div key={id} data-rail-item={id} draggable
        className={`app__rail-item ${dragged === id ? 'is-dragged' : ''} ${drop?.id === id ? (drop.after ? 'is-drop-after' : 'is-drop-before') : ''}`}
        onDragStart={(event) => { event.dataTransfer.setData('text/plain', item.view.id); event.dataTransfer.effectAllowed = 'move'; setDragged(id) }}
        onDragEnd={done}
        onDragOver={(event) => {
          // Only a button of this rail: not a file, a tab or a row from elsewhere.
          if (!dragged || dragged === id) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const box = event.currentTarget.getBoundingClientRect()
          const after = event.clientY > box.top + box.height / 2
          if (drop?.id !== id || drop.after !== after) setDrop({ id, after })
        }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop((was) => was?.id === id ? undefined : was) }}
        onDrop={(event) => {
          event.preventDefault()
          if (dragged && drop) {
            const to = before(drop.after)
            // Dropped where it is already: nothing moves.
            if (moveBefore(ids, dragged, to).join('\n') !== ids.join('\n')) move(dragged, to)
          }
          done()
        }}>
        {render(item)}
      </div>
    )
  })}</>
}
