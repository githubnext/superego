// What a sidebar action that failed says, where it was tried (the projects, Pinned, the foot): one at a time, the
// latest. It stays until × dismisses it, the same thing is tried again and works, or what it was about goes: a project
// out of reach (`Unreachable`) once a machine with it is reached again.
import { useCallback, useEffect, useState } from 'react'
import { IconButton, XIcon } from '@superegotools/ui'
import type { ProjectRow } from './model.ts'

/** A project the window can't open now: on no machine it reaches. */
export class Unreachable extends Error {
  readonly project: string
  constructor(project: string, name: string) {
    super(`${name} isn't on a machine this window reaches now`)
    this.project = project
  }
}

/** `of`: what was tried (a later try of it that works clears it); `project`, the project out of reach it waits on. */
export type Problem = { of: string; text: string; project?: string }

/** Says why it failed (on the console too) and records it, for `of` (what was tried; `doing` itself, by default). */
export type Failed = (doing: string, of?: string) => (error: unknown) => void

/**
 * The sidebar's problem and its lifecycle: `failed(doing)` says one; `attempt(of, doing, run)` runs `run`, clearing
 * the problem of `of` once it works and saying it where it fails; `dismiss`, ×. `rows`, the projects as they are now:
 * a project's problem of being out of reach goes once it's in reach.
 */
export function useProblem(rows?: readonly ProjectRow[]) {
  const [problem, setProblem] = useState<Problem>()
  const failed = useCallback<Failed>((doing, of = doing) => (error) => {
    console.error(`The sidebar: ${doing}`, error)
    setProblem({ of, text: `${doing}: ${error instanceof Error ? error.message : String(error)}`, ...(error instanceof Unreachable ? { project: error.project } : {}) })
  }, [])
  const attempt = useCallback((of: string, doing: string, run: () => Promise<unknown>) => {
    void run().then(() => setProblem((p) => p?.of === of ? undefined : p), failed(doing, of))
  }, [failed])
  const dismiss = useCallback(() => setProblem(undefined), [])
  const reached = Boolean(problem?.project && rows?.some((row) => row.id === problem.project && row.machines.some((m) => m.online)))
  useEffect(() => { if (reached) setProblem(undefined) }, [reached])
  return { problem: reached ? undefined : problem, failed, attempt, dismiss }
}

/** A problem said, with × to dismiss it. */
export function ProblemNote({ problem, onDismiss }: { problem: Problem | undefined; onDismiss(): void }) {
  if (!problem) return null
  return (
    <div className="psb__problem" role="alert">
      <span className="psb__problem-text superego-selectable">{problem.text}</span>
      <IconButton label="Dismiss" className="psb__problem-dismiss" onClick={onDismiss}><XIcon size={12} aria-hidden /></IconButton>
    </div>
  )
}
