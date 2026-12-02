// The New project dialog: a folder on a machine (New thread's folder field: the folders its threads worked in, or
// any typed or browsed to), its name (the folder's unless given) and an icon: an emoji, one of Phosphor's icons by
// name, or an image, sent whole to the machine. It makes the project with `project.create`; Make it a project (the
// Threads sidebar's heading) opens it on that folder. Opened with `useShell().newProject(start)` or `project.new`.
import { useMemo, useState, type FormEvent } from 'react'
import { PROJECTS, type Project, type ThreadInfo } from '@superego/protocol'
import { Button, Dialog, Select } from '@superego/ui'
import { APP } from '../shared/app-settings.ts'
import { has, useValue } from './client.ts'
import { FolderField, recentFolders } from './folder-field.tsx'
import { iconProblem, ProjectFields, type PickedImage } from './project-fields.tsx'
import { useRegistry } from './registry.tsx'
import { useAllThreads, useMachines, useSelection, type NewProjectStart } from './state.tsx'

/** A folder's own name: what a project there is called unless it's named. */
const folderName = (path: string) => path.trim().replace(/\/+$/, '').split('/').at(-1) ?? ''

export function NewProjectDialog({ start, onClose }: { start: NewProjectStart; onClose(): void }) {
  const machines = useMachines().filter((m) => m.state === 'connected' && has(m, 'projects'))
  const threads = useAllThreads()
  const { selection } = useSelection()
  const dispatch = useRegistry().router.dispatch
  const [machineId, setMachineId] = useState(() => [start.machine, selection?.machine, 'local'].find((id) => id && machines.some((m) => m.id === id)) ?? machines[0]?.id)
  const machine = machines.find((m) => m.id === machineId)
  const projects = useValue<Project[]>(machine, PROJECTS)
  const taken = useMemo(() => new Set(Array.isArray(projects) ? projects.flatMap((p) => p.paths) : []), [projects])
  // The folders its threads worked in that aren't a project's yet, the most recent first.
  const folders = useMemo(() => recentFolders(machine ? threads[machine.id] ?? [] as ThreadInfo[] : []).filter((f) => !taken.has(f)), [machine?.id, threads, taken])
  const [path, setPath] = useState(start.machine === undefined || start.machine === machineId ? start.path ?? '' : '')
  const [name, setName] = useState(start.name ?? '')
  const [icon, setIcon] = useState(start.icon ?? '')
  const [image, setImage] = useState<PickedImage>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const typed = iconProblem(icon)

  const browse = async () => {
    try {
      const chosen = await window.superego.call(APP, 'app.pickFolder', { defaultPath: path || undefined }) as string | null
      if (chosen) setPath(chosen)
    } catch (e) {
      console.error('Picking a folder failed', e)
      setError(`Couldn't pick a folder: ${(e as Error).message}`)
    }
  }
  const create = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!machine || busy || !path.trim() || typed) return
    setBusy(true)
    setError(undefined)
    try {
      await dispatch('project.create', {
        path: path.trim(), ...(name.trim() ? { name: name.trim() } : {}),
        ...(image ? { image: { name: image.name, data: image.data } } : icon.trim() ? { icon: icon.trim() } : {}),
      }, { machine: machine.id, source: 'new project' })
      onClose()
    } catch (e) {
      console.error('Making a project failed', e)
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const unsaved = Boolean(name.trim() || icon.trim() || image)

  return (
    <Dialog onClose={onClose} title="New project" size="small" className="new-project" unsaved={unsaved}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!machine || busy || !path.trim() || Boolean(typed)} onClick={() => void create()}>Create</Button>
      </>}>
      {!machine ? <p className="new-project__note">No machine with projects is connected.</p> : (
        <form className="new-project__form" onSubmit={(e) => void create(e)} noValidate>
          {machines.length > 1 && (
            <label className="new-project__field">
              <span className="new-project__label">Machine</span>
              <Select aria-label="Machine" options={machines.map((m) => ({ value: m.id, label: m.label }))} value={machine.id}
                onChange={(value) => { if (value && value !== machine.id) { setMachineId(value); setPath(''); if (!has(machines.find((m) => m.id === value), 'project-icon')) setImage(undefined) } }} />
            </label>
          )}
          <label className="new-project__field">
            <span className="new-project__label">Folder</span>
            <div className="new-project__row">
              <FolderField value={path} onChange={(next) => { setPath(next); setError(undefined) }} folders={folders} autoFocus={!start.path} />
              {machine.id === 'local' && !window.superego.web && <Button onClick={() => void browse()}>Browse…</Button>}
            </div>
          </label>
          <ProjectFields machine={machine} name={name} onName={setName} namePlaceholder={folderName(path) || 'The folder’s name'} autoFocusName={Boolean(start.path)}
            icon={icon} onIcon={setIcon} image={image} onImage={setImage} onError={setError} iconId="new-project-icon" />
          {error && <p className="new-project__problem superego-selectable" role="alert">{error}</p>}
          <button type="submit" hidden />
        </form>
      )}
    </Dialog>
  )
}
