// The Clone project dialog: a project from one machine (`sourceMachine`) onto another it isn't on yet
// (`targetMachine`). It reads the project's record and its folder's origin there (`project.records`, `project.folder`;
// the origin from its remote where the folder doesn't say), asks the target where a clone would go
// (`project.cloneTarget`: its projects folder, else where most of its projects are, else home), and clones it there
// (`project.clone`), joined as that project: its id, name, icon and settings. The folder can be changed (Browse… on
// this computer); each change is asked about again: a checkout of it there already is attached as it is (Attach), and
// anything else there has to be moved away from first. Where the target has no projects folder set
// (`machine.projectsDir`), the folder it went into is remembered as that, unless unticked. Opened by the sidebar's
// Clone to ▸, Edit project's Machines and New thread's + beside its machine.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { MACHINE_PROJECTS_DIR, type Project, type ProjectClone, type ProjectCloneTarget, type ProjectFolder, type ProjectRecord } from '@superegotools/protocol'
import { Button, Dialog, machineStyle, TextField } from '@superegotools/ui'
import { isLive } from './machine-state.ts'
import { APP } from '../shared/app-settings.ts'
import { has } from './client.ts'
import { ProjectIcon } from './project-icon.tsx'
import { useRegistry } from './registry.tsx'
import { useAllProjects, useMachines } from './state.tsx'

/** What a clone did, and on which machine: the project there after, its folder, and whether it was there already (attached). */
export type Cloned = { machine: string; project: Project; path: string; attached: boolean }

export type CloneProjectProps = {
  projectId: string
  /** The machine it's cloned from: one with a folder of it. */
  sourceMachine: string
  /** The machine it's cloned onto. */
  targetMachine: string
  onCloned?(result: Cloned): void
  onClose(): void
}

/** What's cloned: the project's record on the source machine, and the URL to clone it from (none: nothing to clone). */
type Source = { record: ProjectRecord; url?: string }
/** Where it would go, as the target said for the folder asked (`asked`; undefined: the one it suggests). */
type Target = ProjectCloneTarget & { asked: string | undefined }

const message = (e: unknown) => (e as Error).message

export function CloneProjectDialog({ projectId, sourceMachine, targetMachine, onCloned, onClose }: CloneProjectProps) {
  const dispatch = useRegistry().router.dispatch
  const machines = useMachines()
  const from = machines.find((m) => m.id === sourceMachine)
  const to = machines.find((m) => m.id === targetMachine)
  const project = useAllProjects()[sourceMachine]?.find((p) => p.id === projectId)
  const name = project?.name ?? projectId
  const label = to?.label ?? targetMachine
  const why = !from || !isLive(from) ? `${from?.label ?? sourceMachine} isn't connected.`
    : !to || !isLive(to) ? `${label} isn't connected.`
    : !has(to, 'project-clone') ? `${label} can't clone projects: it needs a newer Superego.` : undefined

  const [source, setSource] = useState<Source>()
  const [target, setTarget] = useState<Target>()
  // The folder as typed; `edited` once the user changed it (until then, the one the target suggests).
  const [path, setPath] = useState('')
  const [edited, setEdited] = useState(false)
  const [remember, setRemember] = useState(true)
  const [problem, setProblem] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  // Cloned, but its folder not remembered as the target's projects folder: said, and the dialog only closes.
  const [cloned, setCloned] = useState(false)

  // The record and where to clone it from, once the source's projects are heard.
  const sourcePath = project?.paths[0]
  const read = useRef(false)
  useEffect(() => {
    if (why || !project || read.current) return
    read.current = true
    const on = { machine: sourceMachine, source: 'clone project' }
    const folder = sourcePath
      ? (dispatch('project.folder', { path: sourcePath }, on) as Promise<ProjectFolder>).catch((e: Error) => {
        // Its remote says where to clone it from just as well; without one, why the folder couldn't be read.
        if (project.remote) return console.error(`Reading ${sourcePath} on ${sourceMachine} for its origin`, e)
        throw e
      })
      : Promise.resolve(undefined)
    Promise.all([dispatch('project.records', {}, on) as Promise<ProjectRecord[]>, folder]).then(([records, folder]) => {
      const record = records.find((r) => r.id === projectId)
      if (!record) throw new Error(`${from?.label ?? sourceMachine} no longer has ${name}`)
      const url = folder?.originUrl ?? (project.remote ? `https://${project.remote}.git` : undefined)
      setSource({ record, ...(url ? { url } : {}) })
    }).catch((e: Error) => {
      console.error(`Reading ${name} on ${sourceMachine} to clone it`, e)
      setProblem(message(e))
    })
  }, [why, project, sourcePath])

  // Where it would go: the target's suggestion, then each folder typed, a moment after it's typed.
  const asked = edited ? path.trim() : undefined
  useEffect(() => {
    if (!source?.url || asked === '') return
    let live = true
    const timer = setTimeout(() => {
      dispatch('project.cloneTarget', {
        name: source.record.name ?? name, url: source.url!, id: source.record.id,
        ...(source.record.remote ? { remote: source.record.remote } : {}), ...(asked ? { path: asked } : {}),
      }, { machine: targetMachine, source: 'clone project' }).then((said) => {
        if (!live) return
        const next = said as ProjectCloneTarget
        setProblem(undefined)
        setTarget({ ...next, asked })
        if (asked === undefined) setPath(next.path)
      }, (e: Error) => {
        if (!live) return
        console.error(`Asking ${targetMachine} where ${name} would be cloned`, e)
        setTarget(undefined)
        setProblem(message(e))
      })
    }, asked === undefined ? 0 : 250)
    return () => { live = false; clearTimeout(timer) }
  }, [source, asked])

  const current = target && target.asked === asked ? target : undefined
  const attach = current?.existing === 'same-repo'
  const conflict = current?.existing === 'conflict'
  const offersRemember = Boolean(current && !current.configured && current.dir && !conflict)
  const can = Boolean(source?.url && current && !conflict && !busy && !cloned)

  const browse = async () => {
    try {
      const chosen = await window.superego.call(APP, 'app.pickFolder', { defaultPath: current?.dir ?? undefined }) as string | null
      if (chosen) { setPath(chosen); setEdited(true) }
    } catch (e) {
      console.error('Picking a folder failed', e)
      setError(`Couldn't pick a folder: ${message(e)}`)
    }
  }
  const clone = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!can || !source?.url || !current) return
    setBusy(true)
    setError(undefined)
    const on = { machine: targetMachine, source: 'clone project' }
    let done: ProjectClone
    try {
      done = await dispatch('project.clone', { project: source.record, url: source.url, path: current.path }, on) as ProjectClone
    } catch (e) {
      console.error(`Cloning ${name} onto ${targetMachine}`, e)
      setError(message(e))
      setBusy(false)
      return
    }
    onCloned?.({ machine: targetMachine, project: done.project, path: done.path, attached: done.attached })
    if (offersRemember && remember) {
      try {
        await dispatch('settings.set', { key: MACHINE_PROJECTS_DIR, value: current.dir }, on)
      } catch (e) {
        // The clone stands; only the folder isn't remembered.
        console.error(`Remembering ${current.dir} as ${targetMachine}'s projects folder`, e)
        setError(`${done.attached ? 'Added' : 'Cloned'} into ${done.path}, but couldn't remember ${current.dir} as ${label}'s projects folder: ${message(e)}`)
        setCloned(true)
        setBusy(false)
        return
      }
    }
    onClose()
  }

  const title = <span className="clone-project__title">{attach ? 'Add' : 'Clone'} <ProjectIcon machine={sourceMachine} project={project} size={15} /> <b>{name}</b> to {label}</span>
  const noRemote = source && !source.url
  return (
    <Dialog onClose={onClose} title={title} label={`${attach ? 'Add' : 'Clone'} ${name} to ${label}`} size="small" className="clone-project"
      footer={cloned ? <Button variant="primary" onClick={onClose}>Close</Button> : <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!can} onClick={() => void clone()}>
          {busy ? (attach ? 'Attaching…' : 'Cloning…') : attach ? 'Attach' : 'Clone'}
        </Button>
      </>}>
      {why ? <p className="new-project__note">{why}</p> : noRemote ? (
        <p className="new-project__note" role="status">
          This project has no git remote to clone. Add a folder on {label} from New project instead.
        </p>
      ) : (
        <form className="new-project__form" onSubmit={(e) => void clone(e)} noValidate>
          <label className="new-project__field">
            <span className="new-project__label">Folder on <span className="clone-project__machine" style={machineStyle(to?.colour)}>{label}</span></span>
            <div className="new-project__row">
              <TextField aria-label="Folder" value={path} placeholder={source ? '' : 'Loading…'} disabled={!source?.url || busy || cloned} spellCheck={false}
                onChange={(e) => { setPath(e.target.value); setEdited(true); setError(undefined) }} />
              {targetMachine === 'local' && !window.superego.web && <Button disabled={busy} onClick={() => void browse()}>Browse…</Button>}
            </div>
          </label>
          {source?.url && <p className="clone-project__from superego-selectable" title={source.url}>From {source.url}</p>}
          {attach && <p className="clone-project__note" role="status">Already cloned here — will attach the existing folder instead of cloning.</p>}
          {conflict && <p className="new-project__problem" role="alert">A different folder already exists here — pick another path.</p>}
          {offersRemember && (
            <label className="new-project__make clone-project__remember">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              <span>Remember <code className="superego-selectable">{current!.dir}</code> as {label}'s projects folder</span>
            </label>
          )}
          <button type="submit" hidden />
        </form>
      )}
      {problem && <p className="new-project__problem superego-selectable" role="alert">{problem}</p>}
      {error && <p className="new-project__problem superego-selectable" role="alert">{error}</p>}
    </Dialog>
  )
}
