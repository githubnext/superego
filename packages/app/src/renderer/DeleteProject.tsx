// The Delete project dialog: removes a project from every connected machine that has it (`project.remove`), with an
// opt-in checkbox (unchecked by default) to also permanently delete its folder(s) on disk when the machine(s) support
// `project-delete-folders`. Cleans up sidebar focus and project pins when removed.
import { useState } from 'react'
import type { MachineEntry, Project } from '@superegotools/protocol'
import { Button, Dialog } from '@superegotools/ui'
import { isLive, resting, sharedOf } from './machine-state.ts'
import { MachineDot } from './machine-mark.tsx'
import { has, useAppSetting } from './client.ts'
import { ProjectIcon } from './project-icon.tsx'
import { useRegistry } from './registry.tsx'
import { focusStore, PROJECT_PINS, setFocus } from './sidebar/state.ts'
import { useAllProjects, useMachines } from './state.tsx'

export type DeleteProjectProps = {
  projectId: string
  /** Fallback name and machine id for the title icon if the project disappears while open. */
  name: string
  iconMachine: string
  onDeleted?(): void
  onClose(): void
}

type Target = { machine: MachineEntry; project: Project; online: boolean }

export function DeleteProjectDialog({ projectId, name, iconMachine, onDeleted, onClose }: DeleteProjectProps) {
  const dispatch = useRegistry().router.dispatch
  const machines = sharedOf(useMachines()).filter((m) => m.state !== 'disabled')
  const lists = useAllProjects({ offline: true })
  const [projectPins, setProjectPins] = useAppSetting<string[]>(PROJECT_PINS)

  const targets: Target[] = machines.flatMap((machine) => {
    const project = lists[machine.id]?.find((p) => p.id === projectId)
    return project ? [{ machine, project, online: isLive(machine) }] : []
  })
  const online = targets.filter((t) => t.online)
  const offline = targets.filter((t) => !t.online)
  const sample = online[0]?.project ?? targets[0]?.project
  const displayName = sample?.name ?? name
  const canDeleteFolders = online.length > 0 && online.every((t) => has(t.machine, 'project-delete-folders'))
  const paths = online.flatMap((t) => t.project.paths.map((path) => ({ machine: t.machine, path })))
  const multipleMachines = targets.length > 1
  const multiplePaths = paths.length > 1

  const [deleteFolders, setDeleteFolders] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const remove = async () => {
    if (busy || online.length === 0) return
    setBusy(true)
    setError(undefined)
    const params = deleteFolders && canDeleteFolders ? { id: projectId, deleteFolders: true } : { id: projectId }
    const failures: string[] = []
    let succeeded = 0
    for (const target of online) {
      try {
        await dispatch('project.remove', params, { machine: target.machine.id, source: 'delete project' })
        succeeded++
      } catch (e) {
        console.error(`Deleting project ${displayName} on ${target.machine.label}`, e)
        const msg = e instanceof Error ? e.message : String(e)
        failures.push(online.length > 1 ? `${target.machine.label}: ${msg}` : msg)
      }
    }
    if (succeeded > 0 && failures.length === 0) {
      if (offline.length === 0 && focusStore.get() === projectId) setFocus(null)
      if (offline.length === 0 && Array.isArray(projectPins) && projectPins.includes(projectId)) {
        void setProjectPins(projectPins.filter((id) => id !== projectId)).catch((e: unknown) => {
          console.error(`Unpinning deleted project ${displayName}`, e)
        })
      }
      onDeleted?.()
      onClose()
      return
    }
    setError(failures.join('\n'))
    setBusy(false)
  }

  const title = (
    <span className="clone-project__title">
      Delete <ProjectIcon machine={online[0]?.machine.id ?? iconMachine} project={sample} size={15} /> <b>{displayName}</b>
    </span>
  )
  const confirmLabel = busy ? 'Deleting…'
    : deleteFolders && canDeleteFolders ? (multiplePaths ? 'Delete project and folders' : 'Delete project and folder')
    : 'Delete project'

  return (
    <Dialog onClose={onClose} title={title} label={`Delete ${displayName}`} size="small" className="delete-project"
      footer={<>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" disabled={busy || online.length === 0} onClick={() => void remove()}>{confirmLabel}</Button>
      </>}>
      {online.length === 0 ? (
        <p className="new-project__note">No connected machine has this project.</p>
      ) : (
        <div className="delete-project__body">
          <p className="delete-project__summary">
            Removes <strong>{displayName}</strong> from Superego. Its threads stay in All threads.
          </p>
          {multipleMachines && (
            <ul className="delete-project__machines">
              {targets.map(({ machine, project, online: isOnline }) => (
                <li key={machine.id} className={`delete-project__machine ${isOnline ? '' : 'is-offline'}`} data-machine={machine.id}>
                  <MachineDot machine={machine} />
                  <span className="delete-project__machine-name">{machine.label}</span>
                  <span className="delete-project__machine-path superego-selectable" title={project.paths.join(', ')}>
                    <bdi>{project.paths[0] ?? ''}</bdi>
                  </span>
                  {!isOnline && <span className="delete-project__offline">{resting(machine) ? 'asleep' : 'offline'}</span>}
                </li>
              ))}
            </ul>
          )}
          {offline.length > 0 && (
            <p className="delete-project__note">
              {offline.every((t) => resting(t.machine)) ? 'Sleeping' : 'Offline'} {offline.length === 1 ? 'machine' : 'machines'} ({offline.map((t) => t.machine.label).join(', ')}) won’t be changed until removed there.
            </p>
          )}
          {canDeleteFolders && paths.length > 0 && (
            <div className={`delete-project__folders ${deleteFolders ? 'is-checked' : ''}`}>
              <label className="new-project__make delete-project__toggle">
                <input type="checkbox" checked={deleteFolders} disabled={busy} onChange={(e) => { setDeleteFolders(e.target.checked); setError(undefined) }} />
                <span>{multiplePaths ? 'Also delete project folders from disk' : 'Also delete the project folder from disk'}</span>
              </label>
              <ul className="delete-project__paths">
                {paths.map(({ machine, path }) => (
                  <li key={`${machine.id}:${path}`} className="delete-project__path superego-selectable">
                    {online.length > 1 && <span className="delete-project__path-machine">{machine.label}:</span>}
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
              {deleteFolders && (
                <p className="delete-project__warn" role="status">
                  {multiplePaths ? 'These folders and all their files will be permanently deleted.' : 'This folder and all its files will be permanently deleted.'}
                </p>
              )}
            </div>
          )}
          {error && <p className="new-project__problem superego-selectable" role="alert">{error}</p>}
        </div>
      )}
    </Dialog>
  )
}
