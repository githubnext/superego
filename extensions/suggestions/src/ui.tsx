// suggestions, UI half: what you might send next, numbered, over the composer once the agent has answered. Clicking one
// sends it; right-clicking one offers to send it or to put it in the composer to change first. In the empty composer ←/→ pick one, ⏎ sends it and ⇥ puts it in the box. ⌃1–⌃9
// send the one with that number, wherever the focus is in the thread. One that runs a skill shows the skill's name as
// its chip does, its description as the tooltip; `/archive` shows as Archive, with its icon.
// Under a conversation not started yet (a draft), the same chips say how it might open: asked of the draft's machine
// once as it opens (`suggestions.opening`), kept while it's open, nothing shown until they come (or if the ask fails).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  call, defineUiExtension, keyLabel, useAllProjects, useAllThreads, useComposer, useMachines, useValue, type Composer, type MachineEntry,
  type ThreadDraft,
} from '@superego/app/ui'
import type { ThreadInfo } from '@superego/protocol'
import { ArchiveIcon, ContextMenu, Menu, SparkleIcon } from '@superego/ui'
import { about, ARCHIVE, NEXT, OPENING, type Opened, type OpeningParams, type Peer, type Suggested, type Suggestion } from './shared.ts'
import { peersOf } from './peers.ts'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.slot('composer.above', Suggestions, { order: 200 })
    superego.slot('draft.below', Openers, { order: 200 })
  },
})

function Suggestions({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const next = useValue<Suggested>(machine, NEXT, { scope: thread.id })
  const composer = useComposer()
  const shown = !thread.archived && thread.status.state !== 'working' && !composer.text ? next?.prompts ?? [] : []
  const offered = shown.map((prompt) => prompt.text).join('\n')
  useEffect(() => { composer.suggest(offered ? offered.split('\n') : undefined); return () => composer.suggest(undefined) }, [offered, composer.suggest])
  const row = useRef<HTMLDivElement>(null)
  // One row, scrolled sideways: by a trackpad, or by a mouse's wheel turned into sideways, and to the pill ←/→ pick.
  // Its ends fade where there's more past them.
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const clip = () => {
      el.classList.toggle('is-clipped-start', el.scrollLeft > 1)
      el.classList.toggle('is-clipped-end', el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    }
    const wheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || el.scrollWidth <= el.clientWidth) return
      el.scrollLeft += event.deltaY
      event.preventDefault()
    }
    clip()
    const resized = new ResizeObserver(clip)
    resized.observe(el)
    el.addEventListener('scroll', clip, { passive: true })
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { resized.disconnect(); el.removeEventListener('scroll', clip); el.removeEventListener('wheel', wheel) }
  }, [shown.length > 0, offered])
  useEffect(() => {
    if (composer.picked === undefined) return
    row.current?.querySelectorAll('.suggestions__item')[composer.picked]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [composer.picked])
  if (!shown.length) return null
  return (
    <div className="suggestions" aria-label="Suggestions" ref={row}>
      {shown.map((suggestion, index) => (
        <Chip key={suggestion.text} suggestion={suggestion} index={index} picked={index === composer.picked} composer={composer} />
      ))}
    </div>
  )
}

/** A suggestion's pill: a click sends it; its right-click, to send it or change it first. `index`: its ⌃ key's, if it has one. */
function Chip({ suggestion: { text, skill }, index, picked = false, composer }: { suggestion: Suggestion; index?: number; picked?: boolean; composer: Composer }) {
  const keyed = index !== undefined && index < 9
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger>
        <button type="button" className={`suggestions__item ${picked ? 'is-picked' : ''}`} title={skill?.description ?? (text === ARCHIVE ? 'Archive this thread' : undefined)}
          aria-keyshortcuts={keyed ? `Control+${index + 1}` : undefined} onClick={() => composer.send(text)}>
          {keyed && <span className="suggestions__key" aria-hidden>{keyLabel(`ctrl+${index + 1}`)}</span>}
          {skill
            ? <><span className="suggestions__skill" aria-label={`$${skill.name}`}><SparkleIcon size={12} weight="fill" aria-hidden />{skill.name}</span>{text.slice(skill.name.length + 1)}</>
            : text === ARCHIVE
              ? <span className="suggestions__command" aria-label={ARCHIVE}><ArchiveIcon size={12} aria-hidden />Archive</span>
              : text}
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Popup>
        <Menu.Item onClick={() => composer.send(text)}>Send</Menu.Item>
        <Menu.Item onClick={() => composer.fill(text)}>Edit before sending</Menu.Item>
      </ContextMenu.Popup>
    </ContextMenu.Root>
  )
}

/**
 * Each draft's openers while it's open, by the draft (its machine, folder, profile and title): asked once as it opens,
 * shared by what draws it meanwhile, let go a moment after the last of those goes (a remount keeps it).
 */
const opened = new Map<string, { openers: Promise<string[]>; holders: number }>()

/** A peer with what it last said, as the ask sends it: asked of its machine, left out where that fails. */
async function withAnswer({ machine, thread }: ReturnType<typeof peersOf>[number]): Promise<Peer> {
  try {
    const { text } = await call<{ text: string | null }>(machine.id, 'thread.lastAnswer', { thread: thread.id })
    return { machine: machine.label, title: thread.title, ...(text ? { answer: text } : {}) }
  } catch (error) {
    // The openers are worth asking for without it: logged, and the peer goes with its title alone.
    console.error(`suggestions: reading ${thread.title}'s last answer on ${machine.label}:`, error)
    return { machine: machine.label, title: thread.title }
  }
}

/** How a draft might open: chips under its composer, which its composer sends (`draft.below`). */
function Openers({ machine, draft }: { machine: MachineEntry; draft: ThreadDraft }) {
  const composer = useComposer()
  const machines = useMachines()
  const projects = useAllProjects()
  const threads = useAllThreads()
  // What the window knows as the draft opens: the ask is made once, not again as threads change.
  const known = useRef({ machines, projects, threads })
  known.current = { machines, projects, threads }
  const [openers, setOpeners] = useState<string[]>([])
  const key = JSON.stringify([machine.id, draft.cwd ?? '', draft.profile ?? '', draft.title ?? ''])
  useEffect(() => {
    const cwd = draft.cwd
    if (!cwd) return
    let entry = opened.get(key)
    if (!entry) {
      const ask = async () => {
        const { machines, projects, threads } = known.current
        const peers = await Promise.all(peersOf({ ...draft, machine: machine.id }, machines.filter((m) => m.state === 'connected'), projects, threads).map(withAnswer))
        const params: OpeningParams = { cwd, ...(draft.profile ? { profile: draft.profile } : {}), ...(draft.title ? { title: draft.title } : {}), ...(peers.length ? { peers } : {}) }
        return (await call<Opened>(machine.id, OPENING, params)).prompts
      }
      entry = {
        holders: 0,
        openers: ask().catch((error: unknown) => {
          // A nicety: a failure shows nothing under the draft, which never waits on it; logged here to look into.
          console.error(`suggestions: asking how ${draft.title ?? cwd} on ${machine.label} might open:`, error)
          return []
        }),
      }
      opened.set(key, entry)
    }
    const held = entry
    held.holders++
    let live = true
    void held.openers.then((prompts) => { if (live) setOpeners(prompts) })
    return () => {
      live = false
      held.holders--
      setTimeout(() => { if (held.holders === 0 && opened.get(key) === held) opened.delete(key) })
    }
  }, [key])
  if (!openers.length || composer.text) return null
  return (
    <div className="suggestions suggestions--opening" aria-label="Suggestions">
      {openers.map((text) => <Chip key={text} suggestion={{ text }} composer={composer} />)}
    </div>
  )
}
