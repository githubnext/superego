// The New project dialog: a folder on a machine (New thread's folder field: the folders its threads worked in, or
// any typed or browsed to), its name (the folder's unless given) and an icon: an emoji, one of Phosphor's icons by
// name, or an image, sent whole to the machine. It makes the project with `project.create`; Make it a project (on a
// folder's row in the sidebar, before there's any project) opens it on that folder. Opened with `useShell().newProject(start)` or `project.new`.
// A folder whose repository is a project already, on any machine the window has (the same remote), is offered to that
// project instead (Add to …: the folder joins it on this machine; one picked, where the remote is several projects), or
// made a project apart from every one of them. Either way the window hears it (`project.made`).
// A folder that isn't there yet, on a machine that can make one (`project-folder-create`), is made first (Create it).
// Under WSLg, a folder of this computer's on a Windows drive (`/mnt/c/…`) is said to be slow there (shared/wslg.ts).
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { PROJECTS, type Project, type ProjectFolder, type ProjectRecord, type ThreadInfo } from '@superegotools/protocol'
import { Button, Dialog, Select } from '@superegotools/ui'
import { APP } from '../shared/app-settings.ts'
import { onWindowsDrive } from '../shared/wslg.ts'
import { has, useValue } from './client.ts'
import { FolderField, recentFolders } from './folder-field.tsx'
import { iconProblem, ProjectFields, type PickedImage } from './project-fields.tsx'
import { useRegistry } from './registry.tsx'
import { useAllProjects, useAllThreads, useMachines, useSelection, type NewProjectStart } from './state.tsx'
import { useWslg } from './wslg.tsx'

/** A project another machine (or this one) has with the folder's remote: one to add the folder to, and where it is. */
export type SameRepo = { project: Project; machines: { id: string; label: string }[] }

/**
 * The projects with `remote` among every machine's (by machine id, labelled by `labels`), once each, oldest first: those
 * a folder with that remote could join rather than be made a project of its own.
 */
export function sameRepo(remote: string | undefined, lists: Record<string, readonly Project[] | undefined>, labels: (machine: string) => string): SameRepo[] {
  if (!remote) return []
  const found = new Map<string, SameRepo>()
  for (const [machine, list] of Object.entries(lists)) {
    for (const project of list ?? []) {
      if (project.remote !== remote) continue
      const known = found.get(project.id)
      if (known) known.machines.push({ id: machine, label: labels(machine) })
      else found.set(project.id, { project, machines: [{ id: machine, label: labels(machine) }] })
    }
  }
  return [...found.values()].sort((a, b) => a.project.createdAt - b.project.createdAt || a.project.id.localeCompare(b.project.id))
}

/** A folder's own name: what a project there is called unless it's named. */
const folderName = (path: string) => path.trim().replace(/\/+$/, '').split('/').at(-1) ?? ''

export function NewProjectDialog({ start, onClose }: { start: NewProjectStart; onClose(): void }) {
  const machines = useMachines().filter((m) => m.state === 'connected' && has(m, 'projects'))
  const threads = useAllThreads()
  const allProjects = useAllProjects()
  const { selection } = useSelection()
  const registry = useRegistry()
  const dispatch = registry.router.dispatch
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
  // What the folder is, as the machine says (its remote), a moment after it's typed: a project of that remote on any
  // machine is offered to add it to.
  const [folder, setFolder] = useState<ProjectFolder & { path: string }>()
  // Why the folder couldn't be read for its remote, but that it isn't one (yet); or, where the machine makes a missing
  // one, why it can't make this one.
  const [folderProblem, setFolderProblem] = useState<string>()
  // The folder asked about that isn't there, but the machine would make (`project.create`'s `create`); and whether to.
  const [missing, setMissing] = useState<string>()
  const [makeIt, setMakeIt] = useState(true)
  const makes = has(machine, 'project-folder-create')
  useEffect(() => {
    const asked = path.trim()
    setFolderProblem(undefined)
    if (!machine || !asked || !has(machine, 'project-machine')) { setMissing(undefined); return setFolder(undefined) }
    let live = true
    const timer = setTimeout(() => {
      dispatch('project.folder', { path: asked }, { machine: machine.id, source: 'new project' }).then(
        (said) => { if (live) { setMissing(undefined); setFolder({ ...said as ProjectFolder, path: asked }) } },
        (error: Error & { kind?: string }) => {
          if (!live) return
          setFolder(undefined)
          setMissing(makes && error.kind === 'not_found' ? asked : undefined)
          // Where the machine makes a missing folder, why it can't (outside the home folder, a file in the way).
          if (makes && error.kind === 'invalid') return setFolderProblem(error.message)
          // Not a folder (yet: it's being typed), say: nothing to offer, and Create says what's wrong.
          if (error.kind === 'not_found' || error.kind === 'invalid') return
          console.error(`Reading ${asked} on ${machine.id} for its remote failed`, error)
          setFolderProblem(`Couldn't tell whether it's a project already: ${error.message}`)
        })
    }, 250)
    return () => { live = false; clearTimeout(timer) }
  }, [machine?.id, path])
  const label = (id: string) => machines.find((m) => m.id === id)?.label ?? id
  // The projects of the folder's repository, and the one it's offered to (the oldest, unless another's picked).
  const same = folder?.path === path.trim() && !folder.project ? sameRepo(folder.remote, allProjects, label) : []
  const [target, setTarget] = useState<string>()
  const making = missing !== undefined && missing === path.trim() && makeIt
  // Why making the folder (or the project in it) failed, said under the folder.
  const [makeError, setMakeError] = useState<string>()
  const known = same.find((s) => s.project.id === target) ?? same[0]
  const madeIt = (made: Project, joined: boolean) => {
    if (machine) registry.emit('project.made', { machine: machine.id, project: made, joined })
    onClose()
  }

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
    setMakeError(undefined)
    try {
      const made = await dispatch('project.create', {
        path: path.trim(), ...(name.trim() ? { name: name.trim() } : {}),
        ...(image ? { image: { name: image.name, data: image.data } } : icon.trim() ? { icon: icon.trim() } : {}),
        // Made apart from every project of the same repository: never joined to one by its remote.
        ...(same.length ? { apart: same.map((s) => s.project.id) } : {}),
        ...(making ? { create: true } : {}),
      }, { machine: machine.id, source: 'new project' }) as Project
      madeIt(made, false)
    } catch (e) {
      console.error('Making a project failed', e)
      if (making) setMakeError((e as Error).message)
      else setError((e as Error).message)
      setBusy(false)
    }
  }
  /** Add the folder to the project of the same repository: on this machine, a path of it; else it joins that machine's. */
  const join = async () => {
    if (!machine || !known || busy) return
    setBusy(true)
    setError(undefined)
    try {
      let made: Project
      if (known.machines.some((m) => m.id === machine.id)) {
        made = await dispatch('project.addPath', { id: known.project.id, path: path.trim() }, { machine: machine.id, source: 'new project' }) as Project
      } else {
        const from = known.machines[0]!.id
        const records = await dispatch('project.records', {}, { machine: from, source: 'new project' }) as ProjectRecord[]
        const record = records.find((r) => r.id === known.project.id)
        if (!record) throw new Error(`${label(from)} no longer has ${known.project.name}`)
        made = await dispatch('project.join', { project: record, path: path.trim() }, { machine: machine.id, source: 'new project' }) as Project
      }
      madeIt(made, true)
    } catch (e) {
      console.error(`Adding ${path.trim()} to ${known.project.name} failed`, e)
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const unsaved = Boolean(name.trim() || icon.trim() || image)
  // Under WSLg, this computer's folders on a Windows drive: slow there, Git most of all.
  const wslg = useWslg()
  const windowsDrive = Boolean(wslg) && machine?.id === 'local' && onWindowsDrive(path)

  return (
    <Dialog onClose={onClose} title="New project" size="small" className="new-project" unsaved={unsaved}
      footer={known ? <>
        <Button onClick={onClose}>Cancel</Button>
        <Button disabled={busy || Boolean(typed)} onClick={() => void create()}>Make a separate project</Button>
        <Button variant="primary" disabled={busy} onClick={() => void join()}>Add to {known.project.name}</Button>
      </> : <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!machine || busy || !path.trim() || Boolean(typed)} onClick={() => void create()}>Create</Button>
      </>}>
      {!machine ? <p className="new-project__note">No machine with projects is connected.</p> : (
        <form className="new-project__form" onSubmit={(e) => { if (known) { e.preventDefault(); void join() } else void create(e) }} noValidate>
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
              <FolderField value={path} onChange={(next) => { setPath(next); setError(undefined); setMakeError(undefined) }} folders={folders} autoFocus={!start.path} />
              {machine.id === 'local' && !window.superego.web && <Button onClick={() => void browse()}>Browse…</Button>}
            </div>
            {folderProblem && <span className="new-project__problem superego-selectable" role="alert">{folderProblem}</span>}
            {windowsDrive && <span className="new-project__note" role="status">Folders on Windows drives are slow in WSL, Git most of all. Keep projects in your Linux home folder (~).</span>}
          </label>
          {missing !== undefined && missing === path.trim() && (
            <div className="new-project__missing">
              No folder there yet
              <label className="new-project__make"><input type="checkbox" checked={makeIt} onChange={(e) => setMakeIt(e.target.checked)} /> Create it</label>
            </div>
          )}
          {makeError && <p className="new-project__problem superego-selectable" role="alert">{makeError}</p>}
          {known && (
            <div className="new-project__known" role="status">
              {same.length > 1 ? <>
                This repository is already {same.length} projects
                <Select className="new-project__known-pick" aria-label="Project to add to" value={known.project.id} onChange={(value) => { if (value) setTarget(value) }}
                  options={same.map((s) => ({ value: s.project.id, label: `${s.project.name} (${s.machines.map((m) => m.label).join(', ')})` }))} />
              </> : <><b>{known.project.name}</b> is already a project on {known.machines.map((m) => m.label).join(', ')}</>}
              <div className="new-project__known-detail superego-selectable">Same repository ({known.project.remote}). Added to {known.project.name}, the folder takes its name and icon.</div>
            </div>
          )}
          <ProjectFields machine={machine} name={name} onName={setName} namePlaceholder={folderName(path) || 'The folder’s name'} autoFocusName={Boolean(start.path)}
            icon={icon} onIcon={setIcon} image={image} onImage={setImage} onError={setError} iconId="new-project-icon" />
          {error && <p className="new-project__problem superego-selectable" role="alert">{error}</p>}
          <button type="submit" hidden />
        </form>
      )}
    </Dialog>
  )
}
