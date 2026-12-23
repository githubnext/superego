// Conformance fixtures for a pane kind's owner contract (API ^5.93): what an extension says of its kind (`about.panes`:
// `read`, `acts`, `instead`, `private`), checked as the daemon reads it (`paneKindProblems`); and its pane, drawn in a
// `mountUi` window, asked as the agent's `pane_read` and `pane_act` ask it (`askPane`, through the window's own
// `runPaneAct`, which a machine's `pane.act` reaches), its answers checked against what it declares (`checkPaneKind`):
// a read answered, each act done for the example args given, in the time a machine waits and with the keyboard left
// where it was, args that don't fit refused, a rev it no longer shows refused as stale, and what the agent showed noted
// in the pane (`PaneMoved`) and left at the user's next click there (their takeover).
import {
  contractProblem, PANE_ACT_DONE, PANE_READ, paneKindAbout, valueChecker, type ExtensionAbout, type Json, type PaneActAnswer, type PaneKindAbout,
} from '@superegotools/protocol'
import { runPaneAct } from '@superegotools/app/internals'
import type { TestWindow } from './window.tsx'

/** A read or an act asked of a pane drawn in a test window: by thread and pane id, as the agent's (unless `by: 'user'`). */
export type PaneAsk = { machine?: string; thread: string; pane: string; act: string; args?: Record<string, Json>; rev?: string; by?: 'agent' | 'user' }

/**
 * Ask a pane drawn in `ui` (by `render({ pane })` or `mountUi({ window: true })`) for a read or an act, as a machine's
 * `pane.act` does: its owner's answer (`{ ok: true, text, rev? }`, or a refusal), or undefined where nothing answers (no
 * pane of that id drawn there, or its component does no such act: a machine then asks the next window, and says none
 * draws it). An agent's act is refused (`busy`) while the user's keyboard is in the pane, before its handler runs.
 *
 *   const read = await askPane(ui, { thread: 't1', pane: 'pane-1', act: 'read' })
 */
export async function askPane(ui: TestWindow, ask: PaneAsk): Promise<PaneActAnswer | undefined> {
  return (await timedAsk(ui, ask)).answer
}

/** `askPane`, and how long its owner took to answer (ms), the window's settling before and after left out. */
async function timedAsk(ui: TestWindow, { machine, thread, pane, act, args = {}, rev, by = 'agent' }: PaneAsk): Promise<{ answer: PaneActAnswer | undefined; took: number }> {
  const where = { machine: machine ?? ui.machines[0]?.id ?? 'local', thread, pane }
  await ui.settle()
  const start = performance.now()
  const answer = await runPaneAct(where, act, args, { by, ...(rev ? { rev } : {}) })
  const took = performance.now() - start
  await ui.settle()
  return { answer, took }
}

/** Args shaped as `example` but each of the wrong type (a number for a string, a string for the rest): none fit. */
const misfit = (example: Record<string, Json>): Record<string, Json> =>
  Object.fromEntries(Object.entries(example).map(([name, value]) => [name, typeof value === 'string' ? 12_345 : 'not-this']))

/**
 * What's wrong with how an extension describes a pane kind (`kind`), or each of its kinds, for its agent: none, when
 * it's sound. Each says which kind and why: the contract its `api` doesn't ask for (`contractProblem`); a kind in words
 * alone, or an object saying neither what `pane_read` and `pane_act` do in it nor what does `instead`; a private kind
 * with a read or acts (never asked); an act named `read`, or without a schema for its args (`params`), or whose schema
 * doesn't compile or refuses the example args given (`args`, by act).
 *
 *   expect(paneKindProblems(about)).toEqual([])
 */
export function paneKindProblems(about: Pick<ExtensionAbout, 'name' | 'version' | 'api' | 'panes'>, kind?: string, args: Record<string, Record<string, Json>> = {}): string[] {
  const problems: string[] = []
  const contract = contractProblem(about)
  if (contract) problems.push(contract)
  const kinds = Object.entries(about.panes ?? {}).filter(([name]) => kind === undefined || name === kind)
  if (kind !== undefined && !kinds.length) return [...problems, `Extension ${about.name} doesn't describe a pane kind ${kind}: it describes ${Object.keys(about.panes ?? {}).join(', ') || 'none'}.`]
  for (const [name, described] of kinds) {
    if (typeof described === 'string') {
      problems.push(`Pane kind ${name} is described in words alone: the agent can't read it or act in it, and isn't told why. Describe it as { about, read, acts } (API ^5.93), or say what does instead (instead, API ^5.94).`)
      continue
    }
    const k: PaneKindAbout = paneKindAbout(described)
    const acts = Object.entries(k.acts ?? {})
    if (k.private && (k.read || acts.length)) problems.push(`Pane kind ${name} is private, so its read and acts are never asked: drop them, and say what reads it instead, if anything (instead).`)
    if (!k.private && !k.read && !acts.length && !k.instead) problems.push(`Pane kind ${name} says neither what pane_read and pane_act do in it (read, acts) nor what does instead, or why nothing does (instead).`)
    for (const [act, offered] of acts) {
      if (act === PANE_READ) { problems.push(`Pane kind ${name}'s act "${act}" is reading: say it as read, not as an act.`); continue }
      if (!offered.params) { problems.push(`Pane kind ${name}'s act ${act} has no schema for its args (params): the daemon can't check them (obj({}) for none).`); continue }
      let check: (value: unknown) => void
      try { check = valueChecker(`${name} ${act}`, offered.params) } catch (error) {
        problems.push(`Pane kind ${name}'s act ${act}'s params don't compile: ${(error as Error).message}`)
        continue
      }
      const example = args[act]
      if (example) {
        try { check(example) } catch (error) { problems.push(`The example args of ${name}'s ${act} don't fit its params: ${(error as Error).message}`) }
      }
    }
  }
  return problems
}

/** What `checkPaneKind` checks a pane against: its extension's `about`, the kind, and the pane drawn. */
export type PaneCheck = {
  about: Pick<ExtensionAbout, 'name' | 'version' | 'api' | 'panes'>
  kind: string
  machine?: string
  thread: string
  /** The pane's id: `render({ pane })` draws `pane-1` unless given one; `mountUi({ window: true })`, the thread's panes. */
  pane: string
  /** Args for each act, meant to be done (`{ reveal: { path: 'src/a.ts' } }`): an act without any isn't asked. */
  args?: Record<string, Record<string, Json>>
  /** How long each read and act may take to answer (ms): `PANE_ACT_DONE`, what a machine waits, unless given. */
  answerIn?: number
  /** Where the pane is drawn, to find its note and click in it: its column (`[data-column]`), else the whole page. */
  within?: () => Element | null
}

/**
 * A pane kind checked against what it declares, in a window that draws one: `paneKindProblems`, then the pane asked as
 * the agent asks it. A kind that declares a read answers one (and one that doesn't, doesn't); each act with example
 * args is done, answered within `PANE_ACT_DONE` (`answerIn`: past it, the agent is told it may yet be done) and with the keyboard where it
 * was; the same args each of the wrong type are refused, by its schema (as the daemon checks it) or its handler; an act
 * given a rev other than the one its read gave is refused as stale; an act done by the agent says so in the pane
 * (`PaneMoved`), gone at the user's next click there. The problems found, each saying why (none: it conforms).
 *
 *   expect(await checkPaneKind(ui, { about, kind: 'board', thread: 't1', pane: 'pane-1', args: { reveal: { card: 'c1' } } })).toEqual([])
 */
export async function checkPaneKind(ui: TestWindow, check: PaneCheck): Promise<string[]> {
  const { about, kind, thread, pane, args = {}, answerIn = PANE_ACT_DONE } = check
  const problems = paneKindProblems(about, kind, args)
  const described = about.panes?.[kind]
  if (described === undefined) return problems
  const k = paneKindAbout(described)
  const timed = (act: string, more: Partial<PaneAsk> = {}) => timedAsk(ui, { ...(check.machine ? { machine: check.machine } : {}), thread, pane, act, ...more })
  const ask = async (act: string, more: Partial<PaneAsk> = {}) => (await timed(act, more)).answer
  const slow = (act: string, took: number) => {
    if (took > answerIn) problems.push(`Pane ${pane} (${kind}) took ${Math.round(took)} ms to answer ${act}: a machine waits ${answerIn} ms for a window that took an act, then tells the agent it may yet be done there.`)
  }
  /** What has the keyboard: the element, said for a problem. */
  const focusOf = () => document.activeElement
  const named = (el: Element | null) => !el || el === document.body ? 'nothing' : `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ` class="${el.className}"` : ''}>`
  const within = () => check.within?.() ?? document.querySelector(`[data-column="${CSS.escape(pane)}"]`) ?? document.body
  const said = (answer: PaneActAnswer | undefined) => !answer ? 'no answer' : answer.ok ? `"${answer.text}"` : `refused (${answer.refused}): ${answer.message}`

  const { answer: read, took: readTook } = await timed(PANE_READ)
  if (read) slow(PANE_READ, readTook)
  let rev: string | undefined
  if (k.read && !k.private) {
    if (!read) problems.push(`Pane ${pane} (${kind}) didn't answer a read, though its kind declares one: is it drawn, and does its component give usePaneActs a read?`)
    else if (!read.ok) problems.push(`Pane ${pane} (${kind}) refused a read: ${said(read)}.`)
    else if (!read.text.trim()) problems.push(`Pane ${pane} (${kind}) answered a read with no words.`)
    else rev = read.rev
  } else if (read) {
    problems.push(`Pane ${pane} (${kind}) answers a read its kind doesn't declare (${k.private ? 'private' : 'no read'}): the agent is refused before it's asked, so it's never used.`)
  }
  if (k.private) return problems

  for (const [act] of Object.entries(k.acts ?? {})) {
    const example = args[act]
    if (!example) continue
    const focused = focusOf()
    const { answer: done, took } = await timed(act, { args: example })
    if (!done) { problems.push(`Pane ${pane} (${kind}) didn't answer ${act}, though its kind declares it: does its component give usePaneActs one?`); continue }
    if (!done.ok) { problems.push(`Pane ${pane} (${kind}) refused ${act} ${JSON.stringify(example)}: ${said(done)}.`); continue }
    slow(act, took)
    if (focusOf() !== focused) problems.push(`Pane ${pane} (${kind}) moved the keyboard on the agent's ${act} (from ${named(focused)} to ${named(focusOf())}): an act moves what the pane shows, never the focus.`)
    // What the agent showed, said in the pane, and left at the user's click there.
    const note = await settled(ui, () => within().querySelector('.pane-moved'))
    if (!note) problems.push(`Pane ${pane} (${kind}) said nothing in the pane of the agent's ${act}: show what it did with <PaneMoved> until the user takes it over.`)
    else {
      const inside = note.nextElementSibling ?? note.parentElement
      inside?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      const left = await settled(ui, () => !within().querySelector('.pane-moved'))
      if (!left) problems.push(`Pane ${pane} (${kind}) kept its note of the agent's ${act} after the user's click in it: leave it at their next click or key (PaneMoved's onDone).`)
    }
    // Args that don't fit: refused by its schema, as the daemon checks it, else by its handler; nothing moved.
    const wrong = misfit(example)
    const schema = k.acts?.[act]?.params
    const taken = () => { try { if (schema) valueChecker(`${kind} ${act}`, schema)(wrong); return true } catch { return false } }
    // (An act taking no args has none to get wrong.)
    const fits = Object.keys(wrong).length > 0 && taken()
    if (fits) {
      const odd = await ask(act, { args: wrong })
      if (odd?.ok) problems.push(`Pane ${pane} (${kind}) did ${act} for args that don't fit (${JSON.stringify(wrong)}): its params took them, and so did its handler. Give the act a schema that says each arg's type (params), and refuse what it can't do.`)
      await settled(ui, () => !within().querySelector('.pane-moved:not(.is-error)'))
      within().querySelector<HTMLElement>('.pane-moved__close')?.click()
    }
    // A version it doesn't show any more: refused, nothing moved.
    if (rev) {
      const stale = await ask(act, { args: example, rev: `${rev}-not` })
      if (!stale || stale.ok || stale.refused !== 'stale') problems.push(`Pane ${pane} (${kind}) did ${act} for a rev it doesn't show (its read gave ${rev}): refuse it as stale (${said(stale)}).`)
      await settled(ui, () => !within().querySelector('.pane-moved:not(.is-error)'))
      within().querySelector<HTMLElement>('.pane-moved__close')?.click()
    }
  }
  return problems
}

/** `check`'s first truthy value, letting the window settle between tries; undefined after a second or so. */
async function settled<T>(ui: TestWindow, check: () => T): Promise<T | undefined> {
  for (let tries = 0; tries < 40; tries++) {
    await ui.settle()
    const value = check()
    if (value) return value
    await new Promise((done) => setTimeout(done, 25))
  }
  return undefined
}
