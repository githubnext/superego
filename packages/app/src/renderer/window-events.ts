// What the window tells extensions as it happens (`superego.on`, see WindowEvents): threads' statuses changing, the
// thread shown changing, a machine's provider rejecting its credentials, a project made (project-events.ts), and the
// window's focus and visibility. The
// shell's state feeds it (the changes worked out as shared/changes.ts does); the registry passes it on.
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Project, ProviderRejection, ThreadInfo } from '@superegotools/protocol'
import { rejectionChanges, statusChanges, type Rejected, type Statuses } from '../shared/changes.ts'
import type { MachineEntry } from '../shared/bridge.ts'
import type { Registry } from './registry.tsx'
import type { Selection } from './state.tsx'
import { heardProjects, projectsCreated } from './project-events.ts'
import { readLocalState, setLocalState } from './local-state.ts'

/** Every window's record that the window's machines have had a project: `project.created`'s `first` is once. */
const HAD_PROJECTS = 'projects.had'

const same = (a: Selection | undefined, b: Selection | undefined) => a?.machine === b?.machine && a?.thread === b?.thread

/**
 * Feed the registry's listeners from the shell: the machines, every machine's threads (and its hidden ones), the selection and
 * the thread it shows, and the window's focus and visibility.
 */
export function useWindowEvents(registry: Registry, { machines, threads, rejections, hidden, selection, shown, projects }: {
  machines: MachineEntry[]
  /** Each machine's projects (PROJECTS), by machine id: undefined, not heard (yet). */
  projects?: Record<string, Project[] | undefined>
  threads: Record<string, ThreadInfo[] | undefined>
  /** The threads no list shows (extensions' own, the Superego agent's), by machine: their statuses are heard too. */
  hidden?: Record<string, ThreadInfo[] | undefined>
  rejections: Record<string, ProviderRejection[] | undefined>
  selection: Selection | undefined
  shown: ThreadInfo | undefined
}) {
  // The thread shown first, so a listener hearing of its status sees it as shown, with its new status: set as a render
  // commits (layout effects run before the effects below), not during one that may never commit.
  useLayoutEffect(() => { registry.window.thread = shown; registry.window.machines = machines; registry.window.threads = threads; registry.window.projects = projects ?? {} })
  const statuses = useRef<Statuses>(new Map())
  const selected = useRef<Selection | undefined>(undefined)
  useEffect(() => {
    if (same(selected.current, selection)) return
    const before = selected.current
    selected.current = selection
    registry.emit('select', { selection, before })
  }, [selection?.machine, selection?.thread])
  useEffect(() => {
    const all = { ...threads }
    for (const [machine, list] of Object.entries(hidden ?? {})) if (list?.length) all[machine] = [...threads[machine] ?? [], ...list]
    for (const event of statusChanges(statuses.current, all)) registry.emit('thread.status', event)
  }, [threads, hidden])
  const heard = useRef(heardProjects())
  useEffect(() => {
    if (!projects) return
    const created = projectsCreated(heard.current, projects, readLocalState(HAD_PROJECTS, false, { shared: true }), () => setLocalState(HAD_PROJECTS, true, false, { shared: true }))
    for (const event of created) registry.emit('project.created', event)
  }, [projects])
  const rejected = useRef<Rejected>(new Map())
  useEffect(() => {
    for (const event of rejectionChanges(rejected.current, rejections)) registry.emit('auth.rejected', event)
  }, [rejections])
  useEffect(() => {
    const focus = () => { if (!registry.window.focused) registry.emit('focus', { focused: true }) }
    const blur = () => { if (registry.window.focused) registry.emit('focus', { focused: false }) }
    const visibility = () => {
      const visible = document.visibilityState !== 'hidden'
      if (visible !== registry.window.visible) registry.emit('visibility', { visible })
    }
    // As the window is by now: the registry guessed when it was made, before the page had settled.
    if (document.hasFocus()) focus()
    else blur()
    visibility()
    window.addEventListener('focus', focus)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', visibility)
    return () => { window.removeEventListener('focus', focus); window.removeEventListener('blur', blur); document.removeEventListener('visibilitychange', visibility) }
  }, [])
}
