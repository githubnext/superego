// STAND-INS for what the window's core is getting ("Projects: window pieces"), each thin, all in this one module so
// they're swapped for the real ones in one place once they land:
// - showing another section (`useShell().showSection(id)`): pressing that section's rail button;
// - a project's icon (`<ProjectIcon machine project size? />` from superego/ui): an emoji, a few icons by name, else
//   the folder (an image can't be read here yet);
// - New project (a core dialog, the `project.new` action): the New thread dialog, or, for a folder, `project.create`
//   straight away;
// - the window hearing a first project made: the projects every machine lists, watched from the rail button (always
//   drawn), remembered for every window once seen.
import { useEffect, type ComponentType } from 'react'
import { useDispatch, useLocalState, useShell } from '@superego/app/ui'
import { FolderSimpleIcon, GlobeIcon, SparkleIcon, TreeStructureIcon } from '@superego/ui'
import { projectIconKind, type Project } from '@superego/protocol'

/** Show a section of the window's, by its sidebar view's id. */
export function useShowSection() {
  return (id: string) => {
    const button = document.querySelector<HTMLElement>(`.app__rail [data-rail-item="${CSS.escape(id)}"] :is(button, [role="button"])`)
    if (!button) console.error(`projects-sidebar: no rail button for ${id}`)
    button?.click()
  }
}

const NAMED: Record<string, ComponentType<{ size?: number; weight?: 'duotone' }>> = { globe: GlobeIcon, sparkle: SparkleIcon, 'tree-structure': TreeStructureIcon }

/** A project's icon: its emoji, its icon by name, else the folder. */
export function ProjectIcon({ project, size = 16 }: { machine: string; project: Pick<Project, 'icon'>; size?: number }) {
  const box = { width: size, height: size, fontSize: Math.round(size * 0.86) }
  const kind = project.icon ? projectIconKind(project.icon) : undefined
  const Named = kind === 'name' ? NAMED[project.icon!] : undefined
  if (Named) return <span className="psb-icon psb-icon--name" style={box}><Named size={size * 0.9} weight="duotone" /></span>
  if (kind === 'emoji') return <span className="psb-icon psb-icon--emoji" style={box}>{project.icon}</span>
  return <span className="psb-icon psb-icon--folder" style={box}><FolderSimpleIcon size={size * 0.9} /></span>
}

/** New project: of a folder on a machine when given one, else asked for. Rejects with why it couldn't. */
export function useNewProject() {
  const { newThread } = useShell()
  const dispatch = useDispatch()
  return async (at?: { machine: string; path: string }) => {
    if (!at) return newThread({})
    await dispatch('project.create', { path: at.path }, { machine: at.machine, source: 'projects-sidebar' })
  }
}

/**
 * Call `first` once, the first time a project is made (the count of projects going from none to some, as this window
 * sees it). A window that finds projects already there takes it as done.
 */
export function useFirstProject(count: number | undefined, first: () => void) {
  const [done, setDone] = useLocalState('projects-sidebar.first-project', false, { shared: true })
  const [seenNone, setSeenNone] = useLocalState('projects-sidebar.seen-none', false)
  useEffect(() => {
    if (done || count === undefined) return
    if (count === 0) { if (!seenNone) setSeenNone(true); return }
    setDone(true)
    if (seenNone) first()
  }, [count, done, seenNone])
}
