// A thread's transcript and composer, as the thread's column draws them (a "thread" pane, read-only: no composer):
// scrolled back a page at a time, kept at its end as things come in, and its links followed beside it; shown at a call
// or a question when asked (reveal.ts).
import { UnsentMessages } from './unsent.tsx'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { EntryRecord, InboxState, LiveState } from '@earendil-works/pi-durable'
import type { ThreadInfo } from '@superegotools/protocol'
import { isReadable } from './machine-state.ts'
import { ThreadConnection } from './MachineAuthNotice.tsx'
import type { MachineEntry } from '../shared/bridge.ts'
import { machine as client, keepThreadWarm, useSettings, useThreadView } from './client.ts'
import { Images, imagesIn } from './Markdown.tsx'
import { collector, LinkPlace, useLinkPlace, type LinkPlaceValue } from './links.tsx'
import { APP, THREAD_DETAIL } from '../shared/app-settings.ts'
import { Transcript } from './transcript.tsx'
import { ComposerView } from './composer-view.tsx'
import { WaitingBoard, WaitingBoardContext, WaitingList } from './waiting.tsx'
import { EndedRow, HeldMessages, JobRow, MachineRow } from './job-row.tsx'
import { AskBoard, AskHosts, WaitingAsks } from './asks.tsx'
import { ProfileApprovals } from './profile-approvals.tsx'
import { Slot } from './placement.tsx'
import { RevealCall, useReveal } from './reveal.ts'
import { scrollBehavior } from './scroll.ts'
import { heightHold } from './settle-height.ts'
import { endKeeper, type EndKeeper } from './keep-end.ts'
import { usePaneResume, type ResumeOutcome } from './pane-resume.tsx'

/** How long a place shown on asking (a call, a question) stays lit. */
const LIT_MS = 1_600
/** Far enough up from the end to be offered the way back down. */
/** Whether a message (by its item: its entry's id, `12` or `12:0`) is among those loaded, from the oldest (`oldest`'s id) on. */
const loadedPast = (item: string, oldest: unknown) => {
  const entry = Number.parseInt(item, 10)
  return Number.isFinite(entry) && typeof oldest === 'number' && entry >= oldest
}
const isAway = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight > 200

/** Where a thread shown in a pane was left: the message at its top (its transcript item's key), or its end. */
type ThreadAnchor = { item?: string; end?: boolean }

/**
 * Merge sorted or incoming entries into an already-sorted `entries` array in place of copying + re-sorting every
 * element on every update. Returns the previous array reference when nothing changed.
 */
function mergeEntries(prev: readonly EntryRecord[], incoming: readonly EntryRecord[], minId?: number): EntryRecord[] {
  let out = prev as EntryRecord[]
  let copied = false
  const ensureCopy = () => {
    if (!copied) { out = [...prev]; copied = true }
    return out
  }
  if (minId !== undefined && out.length > 0 && (out[0]!.id as number) < minId) {
    let drop = 0
    while (drop < out.length && (out[drop]!.id as number) < minId) drop++
    if (drop > 0) {
      out = out.slice(drop)
      copied = true
    }
  }
  if (!incoming.length) return out
  for (const entry of incoming) {
    const id = entry.id as number
    const len = out.length
    if (len === 0 || id > (out[len - 1]!.id as number)) {
      ensureCopy().push(entry)
      continue
    }
    // Common case: updating the last entry in place, or binary search for existing/insertion index.
    let lo = 0
    let hi = len - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const midId = out[mid]!.id as number
      if (midId === id) { found = mid; break }
      if (midId < id) lo = mid + 1
      else hi = mid - 1
    }
    if (found >= 0) {
      if (out[found] !== entry) ensureCopy()[found] = entry
    } else {
      ensureCopy().splice(lo, 0, entry)
    }
  }
  return out
}

/**
 * A thread's transcript and composer. `readOnly`: without the composer, as a "thread" pane shows another thread; what
 * it asks still shows, its options and forms answerable there, but nothing's typed to it.
 */
export const ThreadBody = memo(function ThreadBody({ machine, thread, readOnly = false }: { machine: MachineEntry; thread: ThreadInfo; readOnly?: boolean }) {
  const connected = isReadable(machine)
  const detail = useSettings(APP, true)?.values[THREAD_DETAIL]
  const watched = useThreadView(machine.id, connected, thread.id)
  // Kept watched after it's put away, as one of the threads shown lately: going back to it draws it at once.
  useEffect(() => { if (connected) keepThreadWarm(machine.id, thread) }, [machine.id, thread.id, thread.archived, connected])
  const live = watched?.docs['pi.live'] as LiveState | undefined
  const scroller = useRef<HTMLDivElement>(null)
  // Kept at its end, landing there as it opens (keep-end.ts): made with the scroller, in the effect below.
  const keeper = useRef<EndKeeper>(undefined)
  // Scrolled up from the end: the composer offers a way back down.
  const [away, setAway] = useState(false)
  const jumpToEnd = useCallback(() => keeper.current?.toEnd(), [])

  // Scrolling back: the watch holds the newest entries; older ones come a page at a time as the top comes near. Every
  // entry seen is kept (the watch's window slides on as the thread grows), so the transcript only ever grows backwards.
  const seen = useRef<EntryRecord[]>([])
  const [older, setOlder] = useState<{ more: boolean; loading: boolean }>({ more: true, loading: false })
  // Only as entries come and go: what streams in (the live run) changes the watch, not them, and a transcript drawn
  // from the same entries draws again only what's new.
  const entries = useMemo(() => {
    const minId = watched && watched.before === undefined ? ((watched.entries[0]?.id as number | undefined) ?? Infinity) : undefined
    seen.current = mergeEntries(seen.current, watched?.entries ?? [], minId)
    return seen.current
  }, [watched?.entries, watched?.before, older])
  const atStart = watched !== undefined && (watched.before === undefined || (entries[0] !== undefined && !older.more && !older.loading))
  const view = useMemo(() => watched && { ...watched, entries, before: atStart ? undefined : entries[0]?.id }, [watched, entries, atStart])
  const keep = useRef<{ height: number; top: number }>(undefined)
  const loadOlder = useCallback(() => {
    const el = scroller.current
    const first = entries[0]
    if (!el || !first || atStart || older.loading) return
    setOlder((o) => ({ ...o, loading: true }))
    void client(machine.id).call('thread.history', { thread: thread.id, before: first.id as number, limit: 50 }).then(({ entries: page, more }) => {
      keep.current = { height: el.scrollHeight, top: el.scrollTop }
      seen.current = mergeEntries(seen.current, page as EntryRecord[])
      setOlder({ more: more && page.length > 0, loading: false })
    }, () => setOlder((o) => ({ ...o, loading: false })))
  }, [machine.id, thread.id, entries, atStart, older.loading])
  // A page arrived above: what was in view stays where it was.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !keep.current) return
    el.scrollTop = keep.current.top + (el.scrollHeight - keep.current.height)
    keep.current = undefined
    keeper.current?.resized()
  }, [older])
  // Too short to scroll yet, with more before it: keep fetching until it fills the view or starts.
  // Keyed on `entries.length` (not `view`, which changes on every streaming token and would force a synchronous
  // `scrollHeight` layout on every chunk).
  const entryCount = entries.length
  useEffect(() => {
    const el = scroller.current
    if (el && entryCount > 0 && !atStart && !older.loading && el.scrollHeight <= el.clientHeight + 200) loadOlder()
  }, [entryCount, atStart, older.loading])

  // Its images, in messages: files of its folder on its machine.
  const images = useMemo(() => imagesIn(machine, thread.id), [machine, thread.id])

  // At the end, the transcript stays at its end as anything changes size: a reply streaming in, a step opening, code
  // laid out, the composer floating over the end growing (suggestions, a question, files; the transcript keeps room for
  // it below its end, --dock: from the composer's top to the thread's foot, its offset from the foot included, as on a
  // phone over the home indicator or the keyboard). Scrolled up at all (keep-end.ts), it stays where it was put.
  useLayoutEffect(() => {
    const el = scroller.current
    const column = el?.querySelector<HTMLElement>('.thread__column')
    // None, read-only: nothing floats over its end.
    const dock = el?.parentElement?.querySelector<HTMLElement>(':scope > .dock')
    const content = column?.querySelector<HTMLElement>(':scope > .thread__content')
    if (!el || !column || !content) return
    // What shrinks at its end, kept as room under it until it settles, then let go of gently (settle-height.ts). The
    // column is held at its height (its min-height) all along, so a shrink never reaches its layout before it's heard
    // (pulling its end, and the scroll with it, down for a frame); the room is what it's held over its content.
    let contentHeight = 0
    const pads = () => { const style = getComputedStyle(column); return parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) }
    const keep = keeper.current = endKeeper(el, { motion: () => scrollBehavior() === 'smooth' })
    // Opening, nothing's held: it lands at its end as it settles.
    const hold = heightHold({
      holding: () => keep.pinned && keep.landed,
      motion: () => scrollBehavior() === 'smooth',
      room: (px, glide) => {
        column.style.transition = glide ? `min-height ${glide}ms ease-out` : ''
        column.style.minHeight = `${Math.ceil(contentHeight + px)}px`
      },
    })
    const held = () => {
      // Its padding too: the room kept for the composer over its end changes with it.
      contentHeight = content.getBoundingClientRect().height + pads()
      hold.changed(contentHeight)
    }
    const observer = new ResizeObserver((seen) => {
      el.parentElement!.style.setProperty('--dock', dock ? `${Math.ceil(el.getBoundingClientRect().bottom - dock.getBoundingClientRect().top)}px` : '0px')
      if (seen.some((entry) => entry.target === content || entry.target === dock)) held()
      keep.resized()
      // Its end can move away without a scroll (a reply coming in below where it was left): offer the way back then too.
      setAway(isAway(el))
    })
    // Expanding history means reading back. Closing it may leave it at its end, once the height it had is let go of.
    const toggled = (event: Event) => {
      const details = event.target
      if (!(details instanceof HTMLDetailsElement) || !details.parentElement?.classList.contains('transcript__batch')) return
      if (details.open) keep.release()
      else { held(); keep.rejoin() }
    }
    el.addEventListener('toggle', toggled, true)
    observer.observe(column)
    observer.observe(content)
    if (dock) observer.observe(dock)
    // The thread's own height: the keyboard coming up moves the composer without resizing it.
    observer.observe(el)
    return () => { el.removeEventListener('toggle', toggled, true); observer.disconnect(); hold.stop(); keep.stop(); column.style.minHeight = ''; column.style.transition = '' }
  }, [readOnly])
  // Its entries drawn: from here, it has landed once its height stays put.
  const drawn = view !== undefined
  useLayoutEffect(() => { if (drawn) keeper.current?.drawn() }, [drawn, readOnly])

  // Where its Markdown's links are; the transcript's are kept for ⌃O's list.
  const links = useLinkPlace(machine, thread, { source: 'thread' })
  const transcriptLinks = useMemo<LinkPlaceValue>(() => ({ ...links, collect: collector(machine.id, thread.id) }), [links])

  // What its extensions wait on the user for, every extension's: at the transcript's end, and what the composer answers.
  const asks = useMemo(() => new AskBoard(), [machine.id, thread.id])
  const waiting = useMemo(() => new WaitingBoard(), [machine.id, thread.id])

  // Asked to show a place in it (`thread.select`'s `call` or `ask`): once drawn, scrolled into view and lit. A call not
  // drawn yet is in earlier messages, loaded until it's found (not there once the thread's start is: said as a
  // failure); a question is drawn as its extension has it, looked for until reveal.ts gives up.
  const revealing = useReveal(machine.id, thread.id)
  const call = revealing && 'call' in revealing.target ? revealing.target.call : undefined
  useEffect(() => {
    const el = scroller.current
    if (!revealing || !el || !view) return
    const { target } = revealing
    let retry: ReturnType<typeof setTimeout> | undefined
    const attempt = () => {
      const found = 'call' in target
        ? el.querySelector<HTMLElement>(`.reveal-mark[data-call="${CSS.escape(target.call)}"]`)?.nextElementSibling
        : el.querySelector<HTMLElement>(`[data-ask="${CSS.escape(target.ask)}"]`)
      // Its row may be an element of no box of its own (a profile's scope): the first inside it that has one.
      let box: Element | null | undefined = found
      while (box && !box.getClientRects().length && box.firstElementChild) box = box.firstElementChild
      if (box) {
        keeper.current?.release()
        box.scrollIntoView({ block: 'center' })
        box.classList.add('is-revealed')
        const lit = box
        setTimeout(() => lit.classList.remove('is-revealed'), LIT_MS)
        revealing.done()
      } else if ('ask' in target) retry = setTimeout(attempt, 100)
      else if (!atStart) { if (!older.loading) loadOlder() }
      else revealing.fail(new Error(`That call isn't in ${thread.title} any more`))
    }
    attempt()
    return () => clearTimeout(retry)
  }, [revealing, view, atStart, older.loading])

  // In a pane (another thread beside this one), where it was left, on any device (pane-resume.tsx): the message at its
  // top, or its end. A message not drawn yet is in earlier ones, loaded until it's found; not there once its start is,
  // or once those loaded go back past it (its entry's id: `12` or `12:0`), it's gone (cleared, or forked from before it).
  const [seeking, setSeeking] = useState<{ item: string; done(outcome: ResumeOutcome): void }>()
  const resume = usePaneResume<ThreadAnchor>({
    version: 1, ready: drawn && readOnly,
    scroller: () => scroller.current,
    capture: () => {
      const el = scroller.current
      if (!el || keeper.current?.pinned) return { end: true }
      const top = el.getBoundingClientRect().top + 8
      let at: HTMLElement | undefined
      for (const item of el.querySelectorAll<HTMLElement>('[data-item]')) {
        const box = item.getBoundingClientRect()
        if (box.top <= top || !at) at = item
        if (box.top > top) break
      }
      return at?.dataset.item ? { item: at.dataset.item } : { end: true }
    },
    restore: (at) => at.item === undefined ? { ok: true } : new Promise<ResumeOutcome>((done) => setSeeking({ item: at.item!, done })),
  })
  useEffect(() => {
    const el = scroller.current
    if (!seeking || !el || !view) return
    const found = el.querySelector<HTMLElement>(`[data-item="${CSS.escape(seeking.item)}"]`)
    if (found) {
      keeper.current?.release()
      el.scrollTop += found.getBoundingClientRect().top - el.getBoundingClientRect().top - 8
      setSeeking(undefined)
      seeking.done({ ok: true })
    } else if (atStart || loadedPast(seeking.item, view.entries[0]?.id)) {
      // Not drawn, though those loaded go back past it (entries count up): it's gone, no need to load them all.
      setSeeking(undefined)
      seeking.done({ gone: "The message you left it at isn't in this thread any more." })
    } else if (!older.loading) loadOlder()
  }, [seeking, view, atStart, older.loading])

  return (
    <LinkPlace.Provider value={links}>
    <Images.Provider value={images}>
    <WaitingBoardContext.Provider value={waiting}>
    <div className={`thread ${readOnly ? 'thread--read-only' : ''}`}>
      {resume.note}
      {/* The thread itself can hold the focus, to read and scroll from the keyboard; typing there goes on to the prompt (space pages down). */}
      <div className="thread__scroll" ref={scroller} tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key.length !== 1 || e.key === ' ' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || e.target !== e.currentTarget) return
          e.currentTarget.parentElement?.querySelector<HTMLTextAreaElement>(':scope > .dock .composer textarea:not(:disabled)')?.focus()
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          keeper.current?.scrolled()
          setAway(isAway(el))
          el.parentElement?.classList.toggle('is-scrolled', el.scrollTop > 8)
          if (el.scrollTop < el.clientHeight) loadOlder()
        }}>
        <div className="thread__column">
          <div className="thread__content">
          <Slot name="thread.lead" props={{ machine, thread, empty: view ? view.entries.length === 0 : undefined }} />
          <LinkPlace.Provider value={transcriptLinks}>
            <RevealCall.Provider value={call}>
              {view ? <Transcript detail={detail === 'quiet' || detail === 'detailed' ? detail : 'standard'} machine={machine} thread={thread} view={view} live={live} /> : connected && <div className="transcript__more">Loading…</div>}
            </RevealCall.Provider>
            {/* What waits on the user (a question, a form, a permission): the last thing in it, where it was asked. */}
            <HeldMessages machine={machine} thread={thread} />
            <UnsentMessages machine={machine} thread={thread} />
            <JobRow machine={machine} thread={thread} keys={!readOnly} />
            <MachineRow machine={machine} thread={thread} />
            {thread.copy?.ended && <EndedRow ended={thread.copy.ended} />}
            <AskHosts board={asks} machine={machine} thread={thread} />
            <WaitingAsks board={asks} waiting={waiting} machine={machine} thread={thread} />
            <WaitingList keys={!readOnly} />
            <ProfileApprovals key={`${machine.id}/${thread.id}`} machine={machine} thread={thread} />
          </LinkPlace.Provider>
          {!connected && <ThreadConnection machine={machine} />}
          </div>
        </div>
      </div>
      {!readOnly && <ComposerView machine={machine} thread={thread} busy={Boolean(live?.run)} inbox={watched?.docs['pi.inbox'] as InboxState | undefined} entries={view?.entries} onJump={away ? jumpToEnd : undefined} onSent={jumpToEnd} />}
    </div>
    </WaitingBoardContext.Provider>
    </Images.Provider>
    </LinkPlace.Provider>
  )
})
