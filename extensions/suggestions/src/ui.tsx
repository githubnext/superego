// suggestions, UI half: what you might send next, numbered, over the composer once the agent has answered. Clicking one
// sends it; right-clicking one offers to send it or to put it in the composer to change first. In the empty composer ←/→ pick one, ⏎ sends it and ⇥ puts it in the box. ⌃1–⌃9
// send the one with that number, wherever the focus is in the thread. One that runs a skill shows the skill's name as
// its chip does, its description as the tooltip; `/archive` shows as Archive and `/clear` as Start over, with their icons.
// Under a conversation not started yet (a draft), the same chips say how it might open: asked of the draft's machine
// as it opens (`suggestions.opening`) with its project's conversations like it there (and on other machines, if the
// user lets them: Settings → Workspace → Prompt suggestions), kept a few minutes; nothing shown until they come, a faint line if
// the ask fails, nothing on a machine whose suggestions are from before openers.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  call, choiceKeys, defineUiExtension, has, keyLabel, useAllProjects, useAllThreads, useAppSetting, useComposer, useMachines, useValue, type Composer,
  type MachineEntry, type ThreadDraft,
} from '@superegotools/app/ui'
import type { ThreadInfo } from '@superegotools/protocol'
import { ArchiveIcon, ArrowCounterClockwiseIcon, ContextMenu, Menu, SparkleIcon } from '@superegotools/ui'
import { about, ARCHIVE, CLEAR, NEXT, OPENING, OPENING_SINCE, OTHER_MACHINES, type Opened, type OpeningParams, type Peer, type Suggested, type Suggestion } from './shared.ts'
import { peersOf } from './peers.ts'
import './styles.css'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.slot('composer.above', Suggestions, { order: 200 })
    opened = new Map()
    superego.slot('draft.below', Openers, { order: 200 })
    superego.appSettings({
      id: 'suggestions', title: 'Prompt suggestions', tab: 'workspace',
      settings: [{
        key: OTHER_MACHINES, title: 'Include other machines in starter prompts', default: false, type: 'boolean',
        description: "When suggesting starter prompts for a new thread, also share recent threads from this project on your other machines with this machine's Quick model.",
      }],
    })
  },
})

function Suggestions({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const next = useValue<Suggested>(machine, NEXT, { scope: thread.id })
  const composer = useComposer()
  const active = !thread.archived && thread.status.state !== 'working' && !composer.text
  const shown = active ? next?.prompts ?? [] : []
  const failed = active ? next?.failed : undefined
  const offered = shown.map((prompt) => prompt.text).join('\n')
  useEffect(() => { composer.suggest(offered ? offered.split('\n') : undefined); return () => composer.suggest(undefined) }, [offered, composer.suggest])
  useEffect(() => {
    if (next?.failed) console.error(`suggestions: asking for thread ${thread.id} on ${machine.label}:`, next.failed)
  }, [machine.label, thread.id, next?.failed])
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
  if (failed) return <div className="suggestions__failed" title={failed}>Couldn’t suggest prompts: {failed}</div>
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
        <button type="button" className={`suggestions__item ${picked ? 'is-picked' : ''}`} title={skill?.description ?? (text === ARCHIVE ? 'Archive this thread' : text === CLEAR ? 'Start over in a new thread like this one, and archive this one' : undefined)}
          aria-keyshortcuts={keyed ? (choiceKeys(index + 1).startsWith('ctrl+') ? 'Control' : 'Alt') + `+${index + 1}` : undefined} onClick={() => composer.send(text)}>
          {keyed && <span className="suggestions__key" aria-hidden>{keyLabel(choiceKeys(index + 1))}</span>}
          {skill
            ? <><span className="suggestions__skill" aria-label={`$${skill.name}`}><SparkleIcon size={12} weight="fill" aria-hidden />{skill.name}</span>{text.slice(skill.name.length + 1)}</>
            : text === ARCHIVE
              ? <span className="suggestions__command" aria-label={ARCHIVE}><ArchiveIcon size={12} aria-hidden />Archive</span>
              : text === CLEAR
                ? <span className="suggestions__command" aria-label={CLEAR}><ArrowCounterClockwiseIcon size={12} aria-hidden />Start over</span>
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

/** How long a draft's openers are kept, by the draft: opening it again in that time asks nothing. */
const KEPT_FOR = 5 * 60_000

/** What an opening ask came to: its openers, or why it failed. */
type Openers = { prompts: string[] } | { failed: string }

/**
 * Each draft's openers, by the draft (its machine, folder, profile and title, and whether other machines' leads go):
 * asked once as it opens, shared by what draws it, and kept `KEPT_FOR` after they were asked; a failure only while
 * something draws it, so the next open asks again. The daemon half keeps its answer to the same ask (a new commit
 * makes another) a while longer. Begun afresh as the extension is set up.
 */
let opened = new Map<string, { openers: Promise<Openers>; at: number; holders: number }>()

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

/**
 * How a draft might open: chips under its composer, which its composer sends (`draft.below`); a faint line saying so
 * where the ask failed, the error its tooltip. Nothing on a machine whose suggestions are from before openers.
 */
function Openers({ machine, draft }: { machine: MachineEntry; draft: ThreadDraft }) {
  const composer = useComposer()
  const machines = useMachines()
  const projects = useAllProjects()
  const threads = useAllThreads()
  const [others] = useAppSetting<boolean>(OTHER_MACHINES)
  const everywhere = others === true
  // What the window knows as the draft opens: the ask is made once, not again as threads change.
  const known = useRef({ machines, projects, threads })
  known.current = { machines, projects, threads }
  const [openers, setOpeners] = useState<Openers>({ prompts: [] })
  const able = has(machine, `ext:${about.name}@${OPENING_SINCE}`)
  const key = JSON.stringify([machine.id, draft.cwd ?? '', draft.profile ?? '', draft.title ?? '', everywhere])
  useEffect(() => {
    const cwd = draft.cwd
    setOpeners({ prompts: [] })
    if (!cwd || !able) return
    const now = Date.now()
    for (const [k, entry] of opened) if (!entry.holders && now - entry.at > KEPT_FOR) opened.delete(k)
    let entry = opened.get(key)
    if (!entry) {
      const ask = async (): Promise<Openers> => {
        const { machines, projects, threads } = known.current
        // Other machines' conversations go only as the user lets them (Settings → Workspace → Prompt suggestions): what they last
        // said would reach this machine's model.
        const reachable = machines.filter((m) => m.state === 'connected' && (everywhere || m.id === machine.id))
        const peers = await Promise.all(peersOf({ ...draft, machine: machine.id }, reachable, projects, threads).map(withAnswer))
        const params: OpeningParams = { cwd, ...(draft.profile ? { profile: draft.profile } : {}), ...(draft.title ? { title: draft.title } : {}), ...(peers.length ? { peers } : {}) }
        return { prompts: (await call<Opened>(machine.id, OPENING, params)).prompts }
      }
      entry = {
        at: now, holders: 0,
        openers: ask().catch((error: unknown) => {
          // A nicety: the draft never waits on it. Said faintly where the openers would be, and here to look into.
          console.error(`suggestions: asking how ${draft.title ?? cwd} on ${machine.label} might open:`, error)
          return { failed: error instanceof Error ? error.message : String(error) }
        }),
      }
      opened.set(key, entry)
    }
    const held = entry
    held.holders++
    let live = true
    void held.openers.then((said) => { if (live) setOpeners(said) })
    return () => {
      live = false
      held.holders--
      // A failure is let go as the last thing drawing it goes (a remount a tick later keeps it): asked again next time.
      setTimeout(() => {
        if (held.holders === 0 && opened.get(key) === held) void held.openers.then((said) => { if ('failed' in said && opened.get(key) === held && !held.holders) opened.delete(key) })
      })
    }
  }, [key, able])
  if (composer.text) return null
  if ('failed' in openers) return <div className="suggestions__failed" title={openers.failed}>Couldn’t suggest openers</div>
  if (!openers.prompts.length) return null
  return (
    <div className="suggestions suggestions--opening" aria-label="Suggestions">
      {openers.prompts.map((text) => <Chip key={text} suggestion={{ text }} composer={composer} />)}
    </div>
  )
}
