// The sidebar's foot, kept in sight: the notices; Superego's row (while its agent is on), its conversation (Home, ⌘0), its second line its
// threads outside any project, counted, and how many of those are unread, marked as the most pressing one is; then
// Settings (⌘,; on a phone, ⌘ at its end for Commands). Superego's caret (or ← and → on its row) unfolds its threads
// over it, the most recently active first, about 40% of the sidebar's height of them, then "N more · All threads"
// (foot-model.ts); folded, the thread shown stays in sight if it's one of them. Unfolded or not is this window's, kept
// across reloads. Each line is a thread's as under a project: its marks, its right-click (Pin, extensions' items,
// Archive), those it started under it, a step in. With the agent off (or on no machine the window reaches), its threads stay: a plain "Threads" heading
// takes the row's place, its caret (or a click, ← and →) folding them as Superego's does.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CaretRightIcon, ChatsIcon, CommandIcon, GearSixIcon, Glyph, IconButton, List, ListItem, shortcutAttributes, SuperegoMark } from '@superegotools/ui'
import { useShortcut } from '../keys.ts'
import { useLocalState } from '../local-state.ts'
import { Contained } from '../contained.tsx'
import { useApp, useRegistry, styleScope } from '../registry.tsx'
import { useDestinations, useSelection, useSettingsDialog, useShell } from '../state.tsx'
import { AuthNotice } from '../AuthNotice.tsx'
import { KeyAskNotice } from '../KeyAskNotice.tsx'
import { MachineAuthNotice } from '../MachineAuthNotice.tsx'
import { OwnerNotice } from '../OwnerNotice.tsx'
import { ServiceNotice } from '../ServiceNotice.tsx'
import { BuildNotice } from '../BuildNotice.tsx'
import { UpdateNotice } from '../UpdateNotice.tsx'
import { LayoutNotice } from '../layout-text.tsx'
import { DevelopmentNotice } from '../profile-development.tsx'
import { RevokedUiNotice } from '../profile-ui-notice.tsx'
import { footLines, footRoom } from './foot-model.ts'
import { footOf, keyOf, outsideWords, type At } from './model.ts'
import { ThreadRow, useLit } from './Sidebar.tsx'
import { ProblemNote, useProblem } from './problem.tsx'
import { isSuperego, SUPEREGO_AGENT_OPEN, useSuperegoAgent } from './superego.ts'

/** Where this window keeps whether Superego's threads are unfolded. */
const OPEN_KEY = 'sidebar.superego.open'

/** The sidebar's height, as it changes (the window's, until it's laid out): what Superego's threads may take a share of. */
function useSidebarHeight(at: React.RefObject<HTMLElement | null>) {
  const [height, setHeight] = useState(() => typeof window === 'undefined' ? 0 : window.innerHeight)
  useEffect(() => {
    const sidebar = at.current?.closest<HTMLElement>('.psb')
    if (!sidebar) return
    const measure = () => { if (sidebar.clientHeight) setHeight(sidebar.clientHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(sidebar)
    return () => observer.disconnect()
  }, [])
  return height
}

export function Foot({ outside, under, onCommands }: { outside: readonly At[]; under: ReadonlyMap<string, readonly At[]>; onCommands?: (() => void) | undefined }) {
  const app = useApp()
  const { openSettings } = useShell()
  const settings = useSettingsDialog()
  const destinations = useDestinations()
  const { select, thread } = useSelection()
  const { selection } = destinations.previous
  const dispatch = useRegistry().router.dispatch
  const superegoKeys = useShortcut(SUPEREGO_AGENT_OPEN)
  const agent = useSuperegoAgent()
  const settingsKeys = useShortcut('app.settings')
  const commandsKeys = useShortcut('app.palette')
  const allKeys = useShortcut('app.navigator')
  const { problem, failed, attempt, dismiss } = useProblem()
  const [open, setOpen] = useLocalState<boolean>(OPEN_KEY, false)
  const foot = useRef<HTMLDivElement>(null)
  const room = footRoom(useSidebarHeight(foot))
  const { count, unread, shape } = footOf(outside, selection)
  const { lines, more } = footLines(outside, open, room, selection, under)
  const openSuperego = () => attempt(SUPEREGO_AGENT_OPEN, `Opening ${app.name}`, () => dispatch(SUPEREGO_AGENT_OPEN, {}, { source: 'sidebar' }))
  const allThreads = () => void dispatch('app.navigator', {}, { source: 'sidebar' }).catch(failed('Opening All threads'))
  // ← and → on its row: fold its threads, unfold them.
  const foldKeys = (event: KeyboardEvent<HTMLLIElement>) => {
    if (!count || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    setOpen(event.key === 'ArrowRight')
  }
  // Lit as the rows are: none while Settings shows in the thread's place.
  const { selection: shown } = useLit()
  const lit = (at: At) => shown?.machine === at.machine && shown.thread === at.thread.id
  const caret = (
    <button type="button" tabIndex={-1} className="psb-caret" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${agent ? `${app.name}’s threads` : 'threads'}`}
      onClick={(event) => { event.stopPropagation(); setOpen(!open) }}>
      <CaretRightIcon size={10} weight="bold" aria-hidden />
    </button>
  )
  const unreadWord = shape && <span className={`psb-word psb-foot__unread psb-foot__unread--${shape}`}><Glyph shape={shape} />{unread} unread</span>
  return (
    <div className="psb-foot" ref={foot}>
      <div className="psb-foot__notices"><AuthNotice /><MachineAuthNotice /><KeyAskNotice /><OwnerNotice /><ServiceNotice /><BuildNotice /><UpdateNotice /><LayoutNotice /><DevelopmentNotice /><RevokedUiNotice /></div>
      <ProblemNote problem={problem} onDismiss={dismiss} />
      <section className={`psb-foot__superego ${open ? 'is-open' : 'is-folded'}`}>
        {lines.length > 0 && (
          <List className="psb-foot__threads">
            {lines.map((line) => (
              <ThreadRow key={keyOf(line.at)} line={line} seat={undefined} chip lane={false} after={false}
                selected={lit(line.at)} failed={failed} onSelect={select} />
            ))}
            {more > 0 && (
              <li className="psb-foot__more" role="presentation">
                {more} more · <button type="button" className="psb-foot__all" onClick={allThreads}>All threads{allKeys ? ` ${allKeys}` : ''}</button>
              </li>
            )}
          </List>
        )}
        <List className="psb-foot__rows">
          {agent ? (
            <ListItem {...shortcutAttributes(superegoKeys)} className={`psb-row psb-superego ${open ? '' : 'is-folded'}`} selected={Boolean(shown) && isSuperego(thread)} onClick={openSuperego}
              {...(count ? { 'aria-expanded': open } : {})} onKeyDown={foldKeys}
              title={superegoKeys ? `${app.name} (${superegoKeys})` : app.name} leading={<SuperegoMark className="psb-superego__mark" />}>
              <span className="psb-row__name"><span className="psb-row__title">{app.name}</span></span>
              {count > 0 && caret}
              {count > 0 && (
                <span className="psb-row__line">
                  <span className="psb-row__work">{outsideWords(count)}</span>
                  {unreadWord}
                </span>
              )}
            </ListItem>
          ) : count > 0 && (
            // Without the agent, its threads stay: a plain heading of them folds and unfolds them.
            <ListItem className={`psb-foot__head ${open ? '' : 'is-folded'}`} data-drawer-keep aria-expanded={open} onKeyDown={foldKeys} onClick={() => setOpen(!open)}
              leading={<ChatsIcon size={14} aria-hidden />}>
              <span className="psb-foot__name">Threads</span>
              {caret}
              {unreadWord}
            </ListItem>
          )}
          {destinations.pages.map((page) => (
            <ListItem key={page.id} className="psb-destination" data-destination={page.id}
              selected={!settings.open && destinations.active === page} onClick={() => destinations.open(page.id)}
              leading={<Contained inline name={page.owner.extension} scope={styleScope(page.owner)}>{page.icon}</Contained>}
              trailing={page.count && <Contained inline name={page.owner.extension} scope={styleScope(page.owner)}><span className="psb-count"><page.count /></span></Contained>}>
              {page.label}
            </ListItem>
          ))}
          <ListItem {...shortcutAttributes(settingsKeys)} className="psb-settings app__settings" selected={settings.open} onClick={() => openSettings()} title={settingsKeys ? `Settings (${settingsKeys})` : 'Settings'}
            leading={<GearSixIcon size={15} aria-hidden />}
            trailing={onCommands && (
              <IconButton label="Commands" keys={commandsKeys} className="psb-commands" onClick={(event) => { event.stopPropagation(); onCommands() }}>
                <CommandIcon size={15} aria-hidden />
              </IconButton>
            )}>
            Settings
          </ListItem>
        </List>
      </section>
    </div>
  )
}
