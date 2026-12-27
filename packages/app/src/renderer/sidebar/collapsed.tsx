// The sidebar collapsed (⌘/, its button, or its edge dragged short): a column of its projects, 11 in from the window's
// edge and 11 from the sheet beside it. Each project a rounded group, in the sidebar's order: its icon on top (a click
// opens its conversation, as its row does; a dot on it while the conversation asks or has news), then a button per
// thread under it as the sidebar lists them (its lanes, then its other threads): its status glyph (asking, working,
// done unseen), else a faint dot; past five, "+3", which opens the sidebar. The open project's group raised, as its row
// is (its conversation shown as a draft too); idle projects bare and faint, unless open. Pointing at a thread's button
// shows its card; a click opens it, a right-click has its row's menu (`ThreadMenu`). At the foot, Superego's group (its mark, opening its conversation; its threads outside any project; while its agent is off, those
// threads alone) over ⚙ (Settings; a dot on it while there's a notice, which the open sidebar's foot shows). A
// project's dot is what its row says (`rowWord`): needs you, or unread.
import { type ReactNode } from 'react'
import { unread } from '@superegotools/protocol'
import { GearSixIcon, SuperegoMark, Tooltip, TooltipProvider } from '@superegotools/ui'
import { Contained } from '../contained.tsx'
import { useRegistry, useApp, styleScope } from '../registry.tsx'
import { useShortcut } from '../keys.ts'
import { useDestinations, useSelection, useSettingsDialog, useShell, useSidebar } from '../state.tsx'
import { ProjectIcon } from '../project-icon.tsx'
import { AuthNotice } from '../AuthNotice.tsx'
import { KeyAskNotice } from '../KeyAskNotice.tsx'
import { OwnerNotice } from '../OwnerNotice.tsx'
import { ServiceNotice } from '../ServiceNotice.tsx'
import { BuildNotice } from '../BuildNotice.tsx'
import { UpdateNotice } from '../UpdateNotice.tsx'
import { LayoutNotice } from '../layout-text.tsx'
import { DevelopmentNotice } from '../profile-development.tsx'
import { RevokedUiNotice } from '../profile-ui-notice.tsx'
import { keyOf, rowWord, under, type At, type Picked, type ProjectRow, type Word } from './model.ts'
import { Carded, Mark, ThreadMenu, useDrafted, useLit, useOpenProject, type SidebarModel } from './Sidebar.tsx'
import { isSuperego, SUPEREGO_AGENT_OPEN, useSuperegoAgent } from './superego.ts'
import { promptDrop, threadDrop } from './drop.ts'
import { sayFailure } from './state.ts'
import { withUnder } from './foot-model.ts'
import './collapsed.css'

/** How many threads a group shows before "+3". */
export const SHOWN_THREADS = 5

/**
 * The threads a group shows, in order, and how many more there are: the first `most`, the one shown among them
 * (in the last place, if it's further down).
 */
export function shownThreads(threads: readonly At[], selection: Picked | undefined, most = SHOWN_THREADS): { shown: At[]; more: number } {
  if (threads.length <= most) return { shown: [...threads], more: 0 }
  const first = threads.slice(0, most)
  const lit = threads.find((at) => at.machine === selection?.machine && at.thread.id === selection.thread)
  const shown = lit && !first.includes(lit) ? [...first.slice(0, most - 1), lit] : first
  return { shown, more: threads.length - shown.length }
}

/** A project's threads as its group lists them: every line under its row, unfolded (its conversation is the icon). */
export const groupThreads = (row: ProjectRow, selection: Picked | undefined): At[] => under(row, new Set(), selection).map((line) => line.at)

/** The dot on a project's icon, from what its row says: it needs you (asks, failed, or something waits on you), or has news unseen. */
export const badgeOf = (word: Word): 'blocked' | 'done' | undefined => word.tone === 'blocked' ? 'blocked' : word.tone === 'done' ? 'done' : undefined

export function CollapsedSidebar({ model }: { model: SidebarModel }) {
  const { rows, ready } = model
  const listed = rows.filter((row) => !row.idle || row.pinned)
  const idle = rows.filter((row) => row.idle && !row.pinned)
  return (
    <TooltipProvider>
      <nav className="psb-col" aria-label="Projects" data-focus-scope>
        <div className="psb-col__list">
          {ready && [...listed, ...idle].map((row) => <Group key={row.id} row={row} />)}
        </div>
        <Foot outside={withUnder(model.outside, model.outsideUnder)} />
      </nav>
    </TooltipProvider>
  )
}

/** A project's group: its icon, then its threads' buttons. */
function Group({ row: given }: { row: ProjectRow }) {
  const openProject = useOpenProject()
  const { selection, keep } = useLit()
  // Its conversation shown as a draft, not started yet: open, and its icon lit, as its row is.
  const { row, drafting } = useDrafted(given)
  const { selection: shown } = useSelection()
  const word = rowWord(row, shown)
  const { shown: threads, more } = shownThreads(groupThreads(row, keep), keep)
  const lit = Boolean(drafting) || Boolean(row.lead && selection?.machine === row.lead.machine && selection.thread === row.lead.thread.id)
  const badge = badgeOf(word)
  const failed = (error: unknown) => sayFailure('Projects', `Couldn’t open ${row.name}`, error)
  return (
    <div className={`psb-col__group ${row.open ? 'is-open' : ''} ${row.idle && !row.pinned && !row.open ? 'is-idle' : ''}`} data-project={row.id}>
      <Tooltip content={word.text ? `${row.name} · ${word.text}` : row.name}>
        <button type="button" className={`psb-col__project ${lit ? 'is-on' : ''}`} aria-label={row.name} aria-current={lit || undefined}
          {...promptDrop((drop) => openProject(row, undefined, drop))} onClick={() => void openProject(row).catch(failed)}>
          <ProjectIcon machine={(row.machines.find((m) => m.online) ?? row.machines[0])?.id ?? 'local'} project={row} size={18} />
          {badge && <span className={`psb-col__badge psb-col__badge--${badge}`} aria-hidden />}
        </button>
      </Tooltip>
      <Threads threads={threads} more={more} />
    </div>
  )
}

/** What a thread's menu couldn't do, said in the window: the column has no room for it. */
const menuFailed = (doing: string) => (error: unknown) => sayFailure('Threads', doing, error)

/** A group's threads, a button each, and "+3" for the rest (which opens the sidebar). */
function Threads({ threads, more }: { threads: readonly At[]; more: number }) {
  const { select } = useSelection()
  const { selection } = useLit()
  const sidebar = useSidebar()
  return (
    <>
      {threads.map((at) => {
        const on = selection?.machine === at.machine && selection.thread === at.thread.id
        const open = () => select({ machine: at.machine, thread: at.thread.id })
        return (
          <ThreadMenu key={keyOf(at)} at={at} failed={menuFailed}>
            <Carded at={at}>
              <button type="button" className={`psb-col__thread ${on ? 'is-on' : ''} ${unread(at.thread) ? 'is-unread' : ''}`} data-thread={keyOf(at)}
                {...threadDrop(at, open)}
                aria-label={at.thread.title} aria-current={on || undefined} onClick={open}>
                <Mark thread={at.thread} />
              </button>
            </Carded>
          </ThreadMenu>
        )
      })}
      {more > 0 && (
        <Tooltip content={`${more} more: open the sidebar`}>
          <button type="button" className="psb-col__more" onClick={() => sidebar.show('open')}>+{more}</button>
        </Tooltip>
      )}
    </>
  )
}

/** Superego's group (its mark, its threads) over ⚙, a dot on it while there's a notice. */
function Foot({ outside }: { outside: readonly At[] }) {
  const app = useApp()
  const { thread } = useSelection()
  const { selection, keep } = useLit()
  const settings = useSettingsDialog()
  const destinations = useDestinations()
  const { openSettings } = useShell()
  const dispatch = useRegistry().router.dispatch
  const superegoKeys = useShortcut(SUPEREGO_AGENT_OPEN)
  const agent = useSuperegoAgent()
  const settingsKeys = useShortcut('app.settings')
  const { shown, more } = shownThreads(outside, keep)
  const lit = Boolean(selection) && isSuperego(thread)
  const open = () => void dispatch(SUPEREGO_AGENT_OPEN, {}, { source: 'sidebar' }).catch((error: unknown) => sayFailure(app.name, `Couldn’t open ${app.name}`, error))
  return (
    <div className="psb-col__foot">
      {agent ? (
        // With no threads of its own, a bare button, as ⚙ is; with some, a group as a project's.
        <div className={`psb-col__group psb-col__superego ${shown.length ? '' : 'is-bare'} ${lit && shown.length ? 'is-open' : ''}`}>
          <Tooltip content={app.name} keys={superegoKeys}>
            <button type="button" className={`psb-col__project ${lit ? 'is-on' : ''}`} aria-label={app.name} onClick={open}><SuperegoMark className="psb-superego__mark" size={17} aria-hidden /></button>
          </Tooltip>
          <Threads threads={shown} more={more} />
        </div>
      ) : shown.length > 0 && (
        // Without the agent, its threads stay: a group of their buttons alone.
        <div className="psb-col__group psb-col__outside" aria-label="Threads" role="group"><Threads threads={shown} more={more} /></div>
      )}
      {destinations.pages.map((page) => (
        <Tooltip key={page.id} content={page.label}>
          <button type="button" className={`psb-col__destination ${!settings.open && destinations.active === page ? 'is-on' : ''}`}
            aria-label={page.label} aria-current={(!settings.open && destinations.active === page) || undefined} onClick={() => destinations.open(page.id)}>
            <Contained inline name={page.owner.extension} scope={styleScope(page.owner)}>{page.icon}</Contained>
          </button>
        </Tooltip>
      ))}
      <Notices />
      <Tooltip content="Settings" keys={settingsKeys}>
        <button type="button" className={`psb-col__settings ${settings.open ? 'is-on' : ''}`} aria-label="Settings" onClick={() => openSettings()}>
          <GearSixIcon size={16} aria-hidden />
        </button>
      </Tooltip>
    </div>
  )
}

/** The notices the open sidebar's foot shows, kept out of sight here: there for ⚙'s dot (collapsed.css). */
function Notices(): ReactNode {
  return <div className="psb-col__notices" hidden><AuthNotice /><KeyAskNotice /><OwnerNotice /><ServiceNotice /><BuildNotice /><UpdateNotice /><LayoutNotice /><DevelopmentNotice /><RevokedUiNotice /></div>
}
