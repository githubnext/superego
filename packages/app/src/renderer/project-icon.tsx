// A project's icon, as the window draws it wherever a project is named (the Threads sidebar's headings, New project,
// an extension's rows): an emoji, one of Phosphor's icons by name, or an image, which its machine sends
// (`project.icon`: the window can't read a machine's files), each kept once read. None, or one that can't be drawn: a
// folder. Its icon and when it last changed are taken together, from one place: what's given when it says when (a
// `Project`), else the machine's record of it (PROJECTS): a thread's `project` can still name the icon before last.
import { useEffect, useState, type ReactElement } from 'react'
import { PROJECTS, projectIconKind, type Project as ProjectInfo } from '@superegotools/protocol'
import { FolderSimpleIcon, NamedIcon } from '@superegotools/ui'
import { isLive } from './machine-state.ts'
import { call, has, useValue } from './client.ts'
import { useMachines } from './state.tsx'

/** What a project's icon is drawn from: a `Project` (`useValue(machine, PROJECTS)`), a thread's `project`, or the Threads sidebar's. */
export type ProjectIconOf = { id?: string; icon?: string; updatedAt?: number }

/** What `ProjectIcon` draws: a project's icon, on its machine, at a size. */
export type ProjectIconProps = {
  /** The machine the project is on (an image comes from there). */
  machine: string
  project: ProjectIconOf | undefined
  /** In px; 14 unless given. */
  size?: number
  className?: string
}

/** Images read, by machine, project, icon and when the project last changed (an image replaced keeps its name). */
const images = new Map<string, Promise<string>>()

/** A project's icon image from its machine, as a data: URL; read once, again only once it changes. */
export function projectImage(machine: string, id: string, icon: string, updatedAt = 0): Promise<string> {
  const key = `${machine}\u0000${id}\u0000${icon}\u0000${updatedAt}`
  let image = images.get(key)
  if (!image) {
    image = call<{ type: string; data: string }>(machine, 'action.run', { id: 'project.icon', params: { id } })
      .then(({ type, data }) => `data:${type};base64,${data}`)
    // A failed read is tried again the next time it's drawn (once the machine is back, say).
    image.catch(() => { if (images.get(key) === image) images.delete(key) })
    images.set(key, image)
  }
  return image
}

export function ProjectIcon({ machine, project: given, size = 14, className = '' }: ProjectIconProps) {
  const project = useCurrent(machine, given)
  const icon = project?.icon?.trim()
  const kind = icon ? projectIconKind(icon) : undefined
  const classes = `project-icon ${className}`.trim()
  const folder = <FolderSimpleIcon className={classes} size={size} aria-hidden />
  if (!icon || !kind) return folder
  if (kind === 'emoji') {
    return <span className={`${classes} project-icon--emoji`} style={{ width: size, height: size, fontSize: Math.round(size * 0.86) }} aria-hidden>{icon}</span>
  }
  if (kind === 'name') return <NamedIcon className={classes} name={icon} size={size} aria-hidden fallback={folder} />
  return <ProjectImage machine={machine} project={project!} icon={icon} size={size} className={classes} folder={folder} />
}

/**
 * The project as its icon is to be drawn: as given when that says when it last changed; else as its machine's record
 * has it (icon and when, together), once heard; else as given.
 */
function useCurrent(machine: string, project: ProjectIconOf | undefined): ProjectIconOf | undefined {
  const entry = useMachines().find((m) => m.id === machine)
  const ask = Boolean(project?.id) && project?.updatedAt === undefined && has(entry, 'projects') && isLive(entry)
  const records = useValue<ProjectInfo[]>(ask ? entry : undefined, PROJECTS)
  const record = ask && Array.isArray(records) ? records.find((p) => p.id === project!.id) : undefined
  return record ? { id: record.id, ...(record.icon ? { icon: record.icon } : {}), updatedAt: record.updatedAt } : project
}

function ProjectImage({ machine, project, icon, size, className, folder }: { machine: string; project: ProjectIconOf; icon: string; size: number; className: string; folder: ReactElement }) {
  const entry = useMachines().find((m) => m.id === machine)
  const can = Boolean(project.id) && has(entry, 'project-icon') && isLive(entry)
  // An image replaced by another of its kind has the same path: when the project last changed tells them apart.
  const updatedAt = project.updatedAt
  const [shown, setShown] = useState<{ key: string; src?: string; problem?: string }>()
  const key = `${machine}\u0000${project.id}\u0000${icon}\u0000${updatedAt ?? 0}`
  useEffect(() => {
    if (!can || !project.id) return
    let alive = true
    projectImage(machine, project.id, icon, updatedAt).then(
      (src) => { if (alive) setShown({ key, src }) },
      (error: Error) => {
        console.error(`Reading project ${project.id}'s icon on ${machine}`, error)
        if (alive) setShown({ key, problem: error.message })
      })
    return () => { alive = false }
  }, [key, can])
  const now = shown?.key === key ? shown : undefined
  if (!now?.src) {
    // The folder meanwhile; why the image isn't drawn, on hover.
    return now?.problem ? <span className="project-icon__broken" title={`Its icon can't be shown: ${now.problem}`}>{folder}</span> : folder
  }
  return <img className={`${className} project-icon--image`} src={now.src} width={size} height={size} alt="" draggable={false} />
}
