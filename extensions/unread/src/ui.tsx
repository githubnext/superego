// unread, UI half: what agents have for you that you haven't seen (a result, a failure, a question). ⌘U lists them, the
// most pressing first, each saying what it wants in a word (Question, Permission, Failed, Done), to type a few letters of one and go there (after Fut's); with none, it says so and lists
// nothing. ⌘. goes to the next one, in every project or the one you're in. Both count, after the unread, the threads
// where something else waits on you, seen or not (`facts.waiting`: a decision put to you, a stalled lane), said
// "Needs you". On Home (Superego's page), Needs you: the threads waiting on you (a question, a permission, sign-in) or
// whose run failed, then those, to go straight to; with Project pages on, the cards waiting on you first, in every
// project and none (each to its thread, where it's answered), a thread with one not listed again. The counts are the
// sidebar's: each row's word, and the Superego row's.
import { useEffect } from 'react'
import { defineAction, defineUiExtension, has, HomeRow, keyLabel, HomeSection, Picker, useAllCards, useAllThreads, useMachines, useProjects, useSelection, type DeckCard, type MachineEntry, type SlotProps, type Store } from '@superegotools/app/ui'
import { unread, waitingIn, type ThreadInfo } from '@superegotools/protocol'
import { Glyph, HandIcon, StatusGlyph, StatusWord } from '@superegotools/ui'
import { about, SCOPE, type Scope } from './shared.ts'
import { filterUnread, needsYou, nextUnread, shorten, unreadList, type Unread } from './unread.ts'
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
  const several = useMachines().filter((m) => m.state !== 'disabled').length > 1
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
              <span className="unread-list__where">{several || machine !== 'local' ? `${project.name} · ${project.machine.label}` : project.name}</span>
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

/** A card's word: its kind, in the colour of what waits on you. */
function CardWord({ card }: { card: DeckCard }) {
  return <span className="superego-status-word unread-waiting">{card.kind}</span>
}

/** How many Needs you lists before "and N more" (⌘U lists them all). */
const NEEDS_YOU_SHOWN = 8

/**
 * Whether Needs you lists cards: while Project pages is on (a machine the window reaches runs it), whose On deck lists
 * them too. Off, it lists threads alone, as before there were cards (one waiting on a card is waiting, or says so).
 */
const listsCards = (machines: readonly MachineEntry[]) => machines.some((m) => m.state === 'connected' && has(m, 'ext:project-pages'))

const NO_CARDS: readonly DeckCard[] = []

/**
 * On Home: the threads waiting on you or whose run failed, the most pressing first, and with Project pages on the cards
 * waiting on you before them; nothing when none are.
 */
function NeedsYou(props: SlotProps['home.section']) {
  return listsCards(useMachines()) ? <WithCards {...props} /> : <Needs {...props} cards={NO_CARDS} />
}

function WithCards(props: SlotProps['home.section']) {
  return <Needs {...props} cards={useAllCards().open} />
}

function Needs({ machines, cards }: SlotProps['home.section'] & { cards: readonly DeckCard[] }) {
  const threads = useAllThreads()
  const { select } = useSelection()
  const list = needsYou(machines, threads, cards)
  if (!list.length) return null
  const several = machines.length > 1
  const where = (machine: string, thread: ThreadInfo) => several ? `${thread.project.name} · ${machine}` : thread.project.name
  return (
    <HomeSection title="Needs you" chip="need you" icon={<HandIcon size={12} />} count={list.length}>
      {list.slice(0, NEEDS_YOU_SHOWN).map(({ machine, thread, card }) => card
        ? (
          <HomeRow key={card.id} glyph={<Glyph shape={card.tone === 'problem' ? 'error' : 'question'} />} title={card.title}
            detail={`${thread.title} · ${where(machine.label, thread)}`}
            meta={<CardWord card={card} />} onClick={() => select({ machine: machine.id, thread: thread.id })} />
        )
        : (
          <HomeRow key={`${machine.id}/${thread.id}`} glyph={<StatusGlyph status={thread.status} />} title={thread.title}
            detail={thread.status.msg ? shorten(thread.status.msg) : where(machine.label, thread)}
            meta={<Said thread={thread} />} onClick={() => select({ machine: machine.id, thread: thread.id })} />
        ))}
      {list.length > NEEDS_YOU_SHOWN && (
        <HomeRow title={`and ${list.length - NEEDS_YOU_SHOWN} more`} onClick={() => shown.set('open')} />
      )}
    </HomeSection>
  )
}
