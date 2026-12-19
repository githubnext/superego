// canvas, UI half: what a window keeps of one canvas (its view, the bar's mode), by machine and thread: thread ids are
// only unique on their machine, so two machines' threads of one id would share it.
import { useCallback } from 'react'
import { useLocalState } from '@superegotools/app/ui'

/**
 * Like `useLocalState`, kept as `canvas.<name>.<machine>.<thread>` in this window. What was kept under the thread alone
 * (`canvas.<name>.<thread>`, before) is read until this is set, which drops it: kept by whichever machine's thread of
 * that id sets it first.
 */
export function useCanvasState<T>(name: string, machine: string, thread: string): [T | null, (next: T | null) => void] {
  const [kept, setKept] = useLocalState<T | null>(`canvas.${name}.${machine}.${thread}`, null)
  const [before, setBefore] = useLocalState<T | null>(`canvas.${name}.${thread}`, null)
  const set = useCallback((next: T | null) => {
    setKept(next)
    setBefore(null)
  }, [setKept, setBefore])
  return [kept ?? before, set]
}
