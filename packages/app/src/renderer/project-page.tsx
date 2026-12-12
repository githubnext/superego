// A project's page as the core has it: a place of the main area (`useSelection().select({ project })`), drawn by the
// extension that claims it (`superego.projectPage`: Project pages, off unless the user turns it on), and the parts any
// extension draws on it with (`project.section`'s `ProjectSection` and `ProjectSectionRow`, `project.facts`'
// `ProjectFact`). With no page claimed, a project's row opens its conversation, as it did before there were pages.
import type { ComponentType, ReactNode } from 'react'
import { Tooltip } from '@superegotools/ui'
import { has } from './client.ts'
import type { ProjectPageProps } from './extension-api.ts'
import { useRegistry, useRegistryVersion, type Owner } from './registry.tsx'
import { useMachines } from './state.tsx'
import type { MachineEntry } from '../shared/bridge.ts'
import './project-sections.css'

/**
 * The page a project's row opens, if an extension claims one now (`superego.projectPage`): the first whose extension is
 * on, an optional one on a machine the window reaches. None: a row opens the project's conversation.
 */
export function useProjectPage(): { component: ComponentType<ProjectPageProps>; owner: Owner } | undefined {
  const registry = useRegistry()
  useRegistryVersion(registry)
  const machines = useMachines()
  return registry.projectPages.find(({ owner }) => isOn(owner, machines))
}

/** Whether an extension is on for the window: the core's, a profile's, a required one always; an optional one where a machine reached runs it. */
const isOn = (owner: Owner, machines: readonly MachineEntry[]) =>
  !owner.optional || machines.some((m) => m.state === 'connected' && has(m, `ext:${owner.extension}`))

/**
 * In `project.section`: a part of a project's page under a heading (`title`, a `count` after it), an `action` at its
 * end (Show all). Draw one only when there's something in it.
 */
export function ProjectSection({ title, count, action, children }: {
  title: string; count?: number; action?: { label: string; onClick(): void }; children: ReactNode
}) {
  return (
    <section className="project-section" aria-label={title}>
      <h2 className="project-section__title">
        <span>{title}</span>
        {count !== undefined && <span className="project-section__count">{count}</span>}
        {action && <button type="button" className="project-section__action" onClick={action.onClick}>{action.label}</button>}
      </h2>
      <ul className="project-section__rows">{children}</ul>
    </section>
  )
}

/**
 * A row of a `ProjectSection`: a `glyph`, what it is (`title`), small marks after it (`badges`), and at its end what
 * it says (`detail`) and when (`when`). Pressed, `onClick`.
 */
export function ProjectSectionRow({ glyph, title, badges, detail, when, onClick, ...data }: {
  glyph?: ReactNode; title: ReactNode; badges?: ReactNode; detail?: ReactNode; when?: ReactNode; onClick(): void
} & { [data: `data-${string}`]: string | undefined }) {
  return (
    <li className="project-row">
      <button type="button" className="project-row__button" onClick={onClick} {...data}>
        {glyph !== undefined && <span className="project-row__glyph">{glyph}</span>}
        <span className="project-row__title">{title}</span>
        {badges && <span className="project-row__badges">{badges}</span>}
        <span className="project-row__end">
          {detail && <span className="project-row__detail">{detail}</span>}
          {when && <span className="project-row__when">{when}</span>}
        </span>
      </button>
    </li>
  )
}

/**
 * In `project.facts`: a few words of what's true of the project, after its folder in its header (`main ↑3`, `2
 * uncommitted`); `title`, more on hover; `tone`: `warn` for something to see to.
 */
export function ProjectFact({ icon, title, tone, children }: { icon?: ReactNode; title?: string; tone?: 'warn'; children: ReactNode }) {
  const fact = <span className={`project-fact ${tone ? `project-fact--${tone}` : ''}`}>{icon}{children}</span>
  return title ? <Tooltip kind="detail" side="bottom" content={title}>{fact}</Tooltip> : fact
}
