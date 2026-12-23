// The Edit project dialog: a project's name and icon (ProjectFields, as New project asks for them), saved with
// `project.update` on the machine it was opened for. Machines keep a project in step (the newer change wins), so the
// others take it from there. Opened with `useShell().editProject({ machine, id })` or `project.edit`.
// Under them, where there's more than one machine, the machines: those with a folder of it (that folder, quiet), and
// the connected ones without it yet, each with Clone… (CloneProject.tsx) onto it from the machine it was opened for.
import { useState, type FormEvent } from 'react'
import type { MachineEntry, Project } from '@superegotools/protocol'
import { Button, Dialog } from '@superegotools/ui'
import { isLive, sharedOf } from './machine-state.ts'
import { MachineDot } from './machine-mark.tsx'
import { has } from './client.ts'
import { CloneProjectDialog } from './CloneProject.tsx'
import { DeleteProjectDialog } from './DeleteProject.tsx'
import { iconProblem, ProjectFields, type PickedImage } from './project-fields.tsx'
import { useRegistry } from './registry.tsx'
import { useAllProjects, useMachines, type ProjectAt } from './state.tsx'

export function EditProjectDialog({ at, onClose }: { at: ProjectAt; onClose(): void }) {
  const machine = useMachines().find((m) => m.id === at.machine)
  const list = useAllProjects()[at.machine]
  const project = list?.find((p) => p.id === at.id)
  const why = !machine || !isLive(machine) ? `${machine?.label ?? at.machine} isn't connected.`
    : !has(machine, 'projects') ? `${machine.label} doesn't have projects.`
    : list && !project ? `No project ${at.id} on ${machine.label}.` : undefined
  if (why || !project || !machine) {
    return (
      <Dialog onClose={onClose} title="Edit project" size="small" className="edit-project" footer={<Button onClick={onClose}>Close</Button>}>
        <p className="new-project__note">{why ?? 'Loading…'}</p>
      </Dialog>
    )
  }
  return <EditProjectForm key={`${machine.id}/${project.id}`} machine={machine} project={project} onClose={onClose} />
}

function EditProjectForm({ machine, project, onClose }: { machine: MachineEntry; project: Project; onClose(): void }) {
  const dispatch = useRegistry().router.dispatch
  const [name, setName] = useState(project.name)
  const [icon, setIcon] = useState(project.icon ?? '')
  const [image, setImage] = useState<PickedImage>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  // The machine Clone… was pressed for, its dialog open.
  const [cloning, setCloning] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  const typed = iconProblem(icon)
  // Only what changed: an icon left as it was isn't sent again (an image's would be copied onto itself).
  const patch = {
    ...(name.trim() !== project.name ? { name: name.trim() } : {}),
    ...(image ? { image: { name: image.name, data: image.data } } : icon.trim() !== (project.icon ?? '') ? { icon: icon.trim() || null } : {}),
  }
  const changed = Object.keys(patch).length > 0
  const can = !busy && !typed && Boolean(name.trim())
  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!can) return
    if (!changed) return onClose()
    setBusy(true)
    setError(undefined)
    try {
      await dispatch('project.update', { id: project.id, ...patch }, { machine: machine.id, source: 'edit project' })
      onClose()
    } catch (e) {
      console.error(`Changing project ${project.name}`, e)
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog onClose={onClose} title="Edit project" size="small" className="edit-project" unsaved={changed}
      footer={<>
        <Button variant="ghost" className="edit-project__delete" disabled={busy} onClick={() => setDeleting(true)}>Delete project…</Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!can} onClick={() => void save()}>Save</Button>
      </>}>
      <form className="new-project__form" onSubmit={(e) => void save(e)} noValidate>
        <ProjectFields machine={machine} name={name} onName={setName} namePlaceholder={project.name} autoFocusName
          icon={icon} onIcon={setIcon} image={image} onImage={setImage} onError={setError} project={project} iconId="edit-project-icon" />
        <ProjectMachines project={project} onClone={setCloning} />
        {error && <p className="new-project__problem superego-selectable" role="alert">{error}</p>}
        <button type="submit" hidden />
      </form>
      {/* Outside the form: its own submit doesn't bubble (through the portal) into this one's. */}
      {cloning && <CloneProjectDialog projectId={project.id} sourceMachine={machine.id} targetMachine={cloning} onClose={() => setCloning(undefined)} />}
      {deleting && <DeleteProjectDialog projectId={project.id} name={project.name} iconMachine={machine.id} onDeleted={onClose} onClose={() => setDeleting(false)} />}
    </Dialog>
  )
}

/**
 * The machines a project is on (its folder there) and the connected ones it could be cloned onto (Clone…, from
 * the machine it was opened for), each as the window lists them. None while it's on one machine and there's no other to clone it onto.
 */
function ProjectMachines({ project, onClone }: { project: Project; onClone(machine: string): void }) {
  const machines = sharedOf(useMachines()).filter((m) => m.state !== 'disabled')
  const lists = useAllProjects({ offline: true })
  const rows = machines.flatMap((m): { machine: MachineEntry; path?: string }[] => {
    const there = lists[m.id]?.find((p) => p.id === project.id)
    if (there) return [{ machine: m, path: there.paths[0] ?? '' }]
    return isLive(m) && has(m, 'project-clone') ? [{ machine: m, path: undefined }] : []
  })
  if (rows.length < 2) return null
  return (
    <div className="new-project__field edit-project__machines">
      <span className="new-project__label">Machines</span>
      <ul>
        {rows.map(({ machine: m, path }) => (
          <li key={m.id} className="edit-project__machine" data-machine={m.id}>
            <MachineDot machine={m} />
            <span className="edit-project__machine-name">{m.label}</span>
            {path !== undefined
              ? <span className="edit-project__machine-path superego-selectable" title={path}><bdi>{path}</bdi></span>
              : <>
                <span className="edit-project__machine-missing">Not here yet</span>
                <Button variant="ghost" className="edit-project__clone" onClick={() => onClone(m.id)}>Clone…</Button>
              </>}
          </li>
        ))}
      </ul>
    </div>
  )
}
