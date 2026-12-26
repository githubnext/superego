// unread, UI half: what agents have for you that you haven't seen (a result, a failure, a question). ⌘U lists them, the
// most pressing first, each saying what it wants in a word (Question, Permission, Failed, Done), to type a few letters of one and go there (after Fut's); with none, it says so and lists
// nothing. ⌘. goes to the next one, in every project or the one you're in. Both count, after the unread, the threads
// where something else waits on you, seen or not (`facts.waiting`: a decision put to you, a stalled lane), said
// "Needs you". On Home (Superego's page), Needs you: the threads waiting on you (a question, a permission, sign-in) or
// whose run failed, then those, to go straight to. The counts are the sidebar's: each row's word, and the Superego
// row's. On a project's row, "3 for you": what its threads ask of you, pressed, where it's answered (the conversation
// with Lead's board in front, or the thread that asks). On a phone, in a thread: under the composer, at its footer's right end, a count
// of what ⌘. goes through, a tap going to the next.
import { useEffect } from 'react'
import { defineAction, defineUiExtension, HomeRow, keyLabel, HomeSection, Picker, useAllThreads, useAppSetting, useDispatch, useMachines, useNarrow, useProjects, useSelection, type MachineEntry, type SlotProps, type Store } from '@superegotools/app/ui'
import { asksIn, isShared, unread, waitingIn, type ThreadInfo } from '@superegotools/protocol'
import { ArrowRightIcon, Button, HandIcon, StatusGlyph, StatusWord } from '@superegotools/ui'
import { about, SCOPE, type Scope } from './shared.ts'
import { filterUnread, needsYou, nextUnread, shorten, unreadInScope, unreadList, type Unread } from './unread.ts'
import './styles.css'

/** The list: shown, closed, or (asked for with nothing unread) a brief "Nothing unread" instead. */
type Shown = 'open' | 'closed' | 'none'
/** Whether the list is open (set in setup). */
let shown: Store<Shown>

export default defineUiExtension({
  ...about,
  setup(superego) {
    shown = superego.store<Shown>('list', 'closed')
    superego.slot('overlay', UnreadOverlay)
    superego.slot('home.section', NeedsYou, { order: 10 })
    superego.slot('composer.footer', NextUnread)
    superego.slot('project.badge', ForYou)
    superego.appSettings({
      id: 'unread', title: 'Unread', order: 61, tab: 'workspace',
      settings: [{ key: SCOPE, title: `Next unread thread (${keyLabel('mod+.')})`, default: 'all', type: 'choice', options: [
        { value: 'all', label: 'In every project' }, { value: 'project', label: 'In this project' },
      ] }],
    })
    superego.action(defineAction({
      id: 'unread.list', title: 'Unread threads…', keys: 'mod+u',
      run: (_params, c) => shown.set((was) => was === 'open' ? 'closed' : unreadList(c.projects, c.selection).length ? 'open' : 'none'),
    }))
    superego.action(defineAction({
      id: 'unread.next', title: 'Next unread thread', keys: 'mod+.',
      run: (_params, c) => {
        const next = nextUnread(c.projects, c.selection, c.appSetting<Scope>(SCOPE) ?? 'all')
        if (next) c.select(next)
      },
    }))
  },
})

function UnreadOverlay() {
  const state = shown.use()
  if (state === 'none') return <NothingUnread onClose={() => shown.set('closed')} />
  if (state === 'open') return <UnreadList onClose={() => shown.set('closed')} />
  return null
}

/** Said for a moment where the list would be, instead of an empty one: gone by itself, or at a key or a click. */
function NothingUnread({ onClose }: { onClose(): void }) {
  useEffect(() => {
    const done = setTimeout(onClose, 1500)
    window.addEventListener('keydown', onClose)
    window.addEventListener('pointerdown', onClose)
    return () => { clearTimeout(done); window.removeEventListener('keydown', onClose); window.removeEventListener('pointerdown', onClose) }
  }, [])
  return <div className="unread-none" role="status" data-superego-overlay>Nothing unread</div>
}

function UnreadList({ onClose }: { onClose(): void }) {
  const { projects } = useProjects()
  const { selection, select } = useSelection()
  const several = useMachines().filter((m) => m.state !== 'disabled' && isShared(m)).length > 1
  // Live: one seen elsewhere, or a new one, changes the list while it's open.
  const list = unreadList(projects, selection)
  const go = ({ machine, thread }: Unread) => { onClose(); select({ machine, thread: thread.id }) }
  return (
    <Picker<Unread> label="Unread threads" className="unread-list" placeholder="Go to an unread thread" items={list} filter={filterUnread}
      onClose={onClose} onPick={go} empty={list.length ? 'Nothing matches' : 'Nothing unread'}
      row={({ machine, project, thread }) => ({
        key: `${machine}/${thread.id}`,
        glyph: <StatusGlyph status={thread.status} />,
        title: (
          <>
            <span className="unread-list__head">
              <span className="unread-list__title">{thread.title}</span>
              <span className="unread-list__where">{several || machine !== 'local' ? `${project.name} · ${placeOf(project.machine)}` : project.name}</span>
            </span>
            {thread.status.msg && <span className="unread-list__msg">{shorten(thread.status.msg)}</span>}
          </>
        ),
        detail: <Said thread={thread} />,
      })} />
  )
}

/** A thread's word: its status's, or, where it's seen but something else waits on you in it, "Needs you". */
function Said({ thread }: { thread: ThreadInfo }) {
  return unread(thread) || thread.status.state === 'blocked' || thread.status.state === 'error' || !waitingIn(thread)
    ? <StatusWord status={thread.status} />
    : <span className="superego-status-word unread-waiting">Needs you</span>
}

/** Where a thread is, by its machine's name; on one of its own (a cloud VM), whose that is: it's called what the thread is. */
const placeOf = (machine: MachineEntry) => isShared(machine) ? machine.label : machine.kind?.detail ?? machine.kind?.noun ?? machine.label

/** How many Needs you lists before "and N more" (⌘U lists them all). */
const NEEDS_YOU_SHOWN = 8

/** On Home: the threads waiting on you or whose run failed, the most pressing first; nothing when none are. */
function NeedsYou({ machines }: SlotProps['home.section']) {
  const threads = useAllThreads()
  const { select } = useSelection()
  const list = needsYou(machines, threads)
  if (!list.length) return null
  const several = machines.filter(isShared).length > 1
  const where = (machine: string, thread: ThreadInfo) => several ? `${thread.project.name} · ${machine}` : thread.project.name
  return (
    <HomeSection title="Needs you" chip="need you" icon={<HandIcon size={12} />} count={list.length}>
      {list.slice(0, NEEDS_YOU_SHOWN).map(({ machine, thread }) => (
        <HomeRow key={`${machine.id}/${thread.id}`} glyph={<StatusGlyph status={thread.status} />} title={thread.title}
          detail={thread.status.msg ? shorten(thread.status.msg) : where(placeOf(machine), thread)}
          meta={<Said thread={thread} />} onClick={() => select({ machine: machine.id, thread: thread.id })} />
      ))}
      {list.length > NEEDS_YOU_SHOWN && (
        <HomeRow title={`and ${list.length - NEEDS_YOU_SHOWN} more`} onClick={() => shown.set('open')} />
      )}
    </HomeSection>
  )
}

/**
 * On a phone, in a thread, where there's no ⌘.: how many threads it would go through (in its scope, the one shown left
 * out), a tap going to the next as it does; a ghost button at the composer footer's right end, as Queue and Stop are.
 * Nothing on a wider window, or with nothing to go to.
 */
function NextUnread(_props: SlotProps['composer.footer']) {
  const narrow = useNarrow()
  const { projects } = useProjects()
  const { selection, select } = useSelection()
  const [scope = 'all'] = useAppSetting<Scope>(SCOPE)
  if (!narrow) return null
  const count = unreadInScope(projects, selection, scope).list.length
  if (!count) return null
  const go = () => { const next = nextUnread(projects, selection, scope); if (next) select(next) }
  return (
    <Button variant="ghost" className="dock__action unread-next" onClick={go}>
      <span className="unread-next__dot" aria-hidden />{count} unread<ArrowRightIcon size={13} aria-hidden />
    </Button>
  )
}

/**
 * "3 for you" on a project's row: what its threads ask of the user (`asksIn`), on every machine the window reaches.
 * Pressed, where that's answered: with any on its board (its conversation's own, or a lane's), the project as its row
 * opens it, its conversation's own panes (Lead's board) in front; else the first thread that asks.
 */
function ForYou({ project, conversation }: SlotProps['project.badge']) {
  const machines = useMachines()
  const threads = useAllThreads()
  const dispatch = useDispatch()
  const asking = machines.flatMap((machine) => (threads[machine.id] ?? []).flatMap((thread) =>
    thread.project.id === project.id && !thread.archived && !thread.hidden && asksIn(thread) ? [{ machine: machine.id, thread }] : []))
  const count = asking.reduce((n, { thread }) => n + asksIn(thread), 0)
  if (!count) return null
  const onBoard = ({ machine, thread }: (typeof asking)[number]) => machine === conversation?.machine && (thread.id === conversation.thread || thread.parent === conversation.thread)
  const open = () => asking.some(onBoard) || !asking[0]
    ? dispatch('project.goto', { project: project.id, front: true })
    : dispatch('thread.select', { machine: asking[0].machine, thread: asking[0].thread.id })
  return (
    <button type="button" tabIndex={-1} className="unread-for-you" title={`${count} waiting on you`}
      onClick={(e) => { e.stopPropagation(); void open().catch((error: unknown) => console.error('unread: opening what waits on you failed:', error)) }}>{count} for you</button>
  )
}
