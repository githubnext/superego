// A project's name and icon, as New project and Edit project ask for them: a tile showing the icon, the name, and the
// icon as an emoji, one of Phosphor's icons by name, or an image (picked here and sent whole to the machine, where it
// has `project-icon`). Editing a project whose icon is an image: that image, kept unless removed or replaced.
import { useRef, type ChangeEvent } from 'react'
import { projectIconKind, type MachineEntry } from '@superegotools/protocol'
import { Button, hasIconNamed, IconButton, TextField, XIcon } from '@superegotools/ui'
import { has } from './client.ts'
import { ProjectIcon, type ProjectIconOf } from './project-icon.tsx'

/** The biggest image an icon can be (the machine refuses more). */
export const MAX_IMAGE = 1024 * 1024

/** An image picked for the icon: its file's name, its bytes in base64, and an address to preview it by. */
export type PickedImage = { name: string; data: string; url: string }

/** What's wrong with an icon as typed (an emoji, an icon's name, or an image's full path on the machine), if anything. */
export function iconProblem(icon: string): string | undefined {
  const text = icon.trim()
  if (!text) return undefined
  if (/\s/.test(text)) return 'One emoji or one icon name'
  const kind = projectIconKind(text)
  if (kind === 'name' && !hasIconNamed(text)) return `No icon named ${text}`
  if (kind === 'image' && !text.startsWith('/')) return 'An image by its full path, or Image…'
  return undefined
}

export type ProjectFieldsProps = {
  machine: MachineEntry
  name: string
  onName(name: string): void
  /** What the name is when left empty (New project: the folder's). */
  namePlaceholder: string
  autoFocusName?: boolean
  /** The icon as typed. */
  icon: string
  onIcon(icon: string): void
  image: PickedImage | undefined
  onImage(image: PickedImage | undefined): void
  /** What went wrong picking an image (too big, unreadable), or undefined once the icon changes. */
  onError(error: string | undefined): void
  /** The project being edited: its icon as it is, an image of it drawn from its machine. */
  project?: ProjectIconOf
  /** The icon field's id (its label's `for`). */
  iconId: string
}

export function ProjectFields({ machine, name, onName, namePlaceholder, autoFocusName, icon, onIcon, image, onImage, onError, project, iconId }: ProjectFieldsProps) {
  const file = useRef<HTMLInputElement>(null)
  const typed = iconProblem(icon)
  const canImage = has(machine, 'project-icon')
  // The project's own image, kept as it is: shown by its file's name, drawn from its machine.
  const kept = !image && Boolean(project?.icon) && icon === project?.icon && projectIconKind(icon) === 'image'
  const pickImage = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0]
    event.target.value = ''
    if (!chosen) return
    if (chosen.size > MAX_IMAGE) return onError(`An icon image is up to 1 MB; ${chosen.name} is ${Math.ceil(chosen.size / 1024)} KB`)
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      onImage({ name: chosen.name, data: url.slice(url.indexOf(',') + 1), url })
      onIcon('')
      onError(undefined)
    }
    reader.onerror = () => {
      console.error(`Reading ${chosen.name} failed`, reader.error)
      onError(`Couldn't read ${chosen.name}: ${reader.error?.message ?? 'unknown error'}`)
    }
    reader.readAsDataURL(chosen)
  }
  const chip = (label: string, remove: () => void) => (
    <span className="new-project__image superego-selectable">{label}<IconButton label="Remove image" onClick={remove}><XIcon size={12} aria-hidden /></IconButton></span>
  )
  // Its own image is drawn by the project's id; anything typed, by itself.
  const shown = typed ? undefined : icon.trim() === project?.icon ? project : { icon: icon.trim() }
  return (
    <>
      <div className="new-project__identity">
        {/* An image fills the tile, rounded as the sidebar rounds it; an emoji or an icon's name sits in it. */}
        <span className={`new-project__tile${image || kept ? ' new-project__tile--image' : ''}`} aria-hidden>
          {image ? <img src={image.url} alt="" width={44} height={44} /> : <ProjectIcon machine={machine.id} project={shown} size={kept ? 44 : 28} />}
        </span>
        <label className="new-project__field">
          <span className="new-project__label">Name</span>
          <TextField value={name} placeholder={namePlaceholder} onChange={(e) => onName(e.target.value)}
            autoFocus={autoFocusName} autoComplete="off" spellCheck={false} />
        </label>
      </div>
      <div className="new-project__field">
        <label className="new-project__label" htmlFor={iconId}>Icon</label>
        <div className="new-project__row">
          {image ? chip(image.name, () => onImage(undefined))
            : kept ? chip(icon.split('/').at(-1) ?? icon, () => { onIcon(''); onError(undefined) })
            : <TextField id={iconId} value={icon} placeholder="🦊 or rocket-launch" onChange={(e) => { onIcon(e.target.value); onError(undefined) }}
                aria-invalid={typed ? true : undefined} autoComplete="off" spellCheck={false} />}
          {canImage && <Button onClick={() => file.current?.click()}>Image…</Button>}
          <input ref={file} type="file" hidden accept=".png,.svg,.jpg,.jpeg,.gif,.webp,.ico,image/*" onChange={pickImage} />
        </div>
        {typed && <p className="new-project__problem" role="alert">{typed}</p>}
      </div>
    </>
  )
}
