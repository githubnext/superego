// The places to start a thread besides the machines there are, as this computer's daemon lists them (`place.list`) for a
// folder of its own: "New cloud VM". Asked for as what lists them is drawn, and again as it's opened. And what one is,
// once it's picked (`place.describe`): what a thread there starts from, and the models there'll be.
import { useEffect, useSyncExternalStore } from 'react'
import type { PlaceDescription, PlaceInfo, Project } from '@superegotools/protocol'
import { methodCache } from './client.ts'
import { useHome } from './away.tsx'

/** A method's answer from this computer, for these params and no others (`useMethod` shows the last thing's meanwhile). */
function useAnswer<R>(method: string, params: object | undefined) {
  const home = useHome('places')
  const entry = methodCache.get('local', method, params ?? {})
  const { data, has, error, loading } = useSyncExternalStore(entry.subscribe, () => entry.state)
  const on = Boolean(home && params)
  useEffect(() => { if (on && !entry.fresh(1_000)) void entry.ask() }, [entry, on])
  return { data: on && has ? data as R : undefined, error: on ? error : undefined, loading: on && loading, again: () => { if (on) void entry.ask(true) } }
}

/** The folder on this computer a thread at a place would start from: a draft's own, or its project's here. None: no places. */
export function folderHere(at: { machine: string; cwd?: string | undefined }, projects: Readonly<Record<string, readonly Project[] | undefined>>): { cwd: string; project?: string } | undefined {
  const project = at.cwd ? projects[at.machine]?.find((p) => p.paths.includes(at.cwd!)) : undefined
  const cwd = at.machine === 'local' ? at.cwd : project && projects.local?.find((p) => p.id === project.id)?.paths[0]
  return cwd ? { cwd, ...(project ? { project: project.id } : {}) } : undefined
}

type From = { cwd: string; project?: string } | undefined
const NONE: PlaceInfo[] = []
/** The places offered for a folder; `again` asks anew (a menu opening). */
export function usePlaces(from: From) {
  const { data, error, again } = useAnswer<PlaceInfo[]>('place.list', from)
  return { places: data ?? NONE, error, again }
}

/** A place as it's picked: what it says of itself, once it has. */
export type Picked = { id: string; info: PlaceInfo | undefined; description: PlaceDescription | undefined; error: Error | undefined }
export function usePlace(id: string | undefined, from: From, places: readonly PlaceInfo[]): Picked | undefined {
  const { data, error } = useAnswer<PlaceDescription>('place.describe', id !== undefined && from ? { ...from, place: id } : undefined)
  return id === undefined ? undefined : { id, info: places.find((p) => p.id === id), description: data, error }
}
