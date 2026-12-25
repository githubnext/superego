// Lead's board_* tools: planning waves (board_plan), putting decisions to the user (board_ask, with checked
// screenshots and panes), closing decisions (board_close), and clearing settled work (board_clear).
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { relative, resolve, sep } from 'node:path'
import {
  arr, bool, defineTool, lit, obj, opt, str, union,
  type AskedDecision, type DaemonApi, type DecisionOpen, type ThreadInfo,
} from 'superego'
import { isGo, named as nameOf, type BoardDecisions } from './board-decisions.ts'
import {
  LANE_KINDS, type Known, type LaneReview, type Plan, type PlanLane,
} from './shared.ts'
import { planOf, withReviews, type PlanArgs } from './graph.ts'
import { reviewName, UNBOUND } from './review.ts'
import { linkTo, named, type Remote } from './remote.ts'

/** A decision's options take a number key each on the board, and Other… (an answer in words) the next: at most eight. */
const OPTIONS = 8
/** How many screenshots a decision shows, besides its options' own. */
const DECISION_IMAGES = 8

const text = (value: string) => ({ output: [{ type: 'text' as const, text: value }] })
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const listedNames = (names: readonly string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const idLike = (ref: string) => /^\d+$/.test(ref)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** A file's path as given to the lead (relative to its folder, whole, or from home), whole. */
const wholePath = (folder: string, path: string) =>
  path === '~' ? homedir() : path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(folder, path)
/** Where `path` is, really, if it's a file there; else why not, in words. */
async function fileAt(path: string): Promise<{ real: string } | { problem: string }> {
  try {
    const info = await stat(path)
    return info.isFile() ? { real: await realpath(path) } : { problem: `${path} isn't a file` }
  } catch (error) {
    return { problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? `${path} isn't there` : `${path} can't be read: ${message(error)}` }
  }
}
/** `path` relative to `folder` when it's inside it (both real paths), else undefined. */
const inside = (folder: string, path: string) => path.startsWith(folder === sep ? folder : folder + sep) ? relative(folder, path) : undefined

export type BoardToolsState = {
  plan?: Plan
  reviews?: Record<string, LaneReview>
}

export type BoardToolsDeps<S extends BoardToolsState> = {
  superego: DaemonApi
  leadOf(conversationId: number): string
  state: { get(leadId: string): Promise<S | undefined> }
  keep(leadId: string, edit?: (s: S) => S, known?: Record<string, Known>): Promise<S | undefined>
  clear(leadId: string): Promise<{ reports: number; decisions: number; plan: boolean }>
  decisions: Pick<BoardDecisions, 'of'>
  boardEmpty(leadId: string): Promise<boolean>
  showBoard(leadId: string): Promise<void>
  poke(): unknown
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  remoteThreads(leadId: string): Promise<Array<{ label: string; lanes: Array<{ key: string; r: Remote; lane: ThreadInfo | undefined }> }>>
}

export function createBoardTools<S extends BoardToolsState>({
  superego, leadOf, state, keep, clear, decisions: asked, boardEmpty, showBoard, poke, live, remoteThreads,
}: BoardToolsDeps<S>) {
  /**
   * The lanes of `leadId` named in `names` (ids, keys or titles) that wait on the user's answer to their own question,
   * here or on another machine, as links (`named`, for one there).
   */
  async function lanesAsking(leadId: string, names: readonly string[]): Promise<string[]> {
    if (!names.length) return []
    const asks = (t: ThreadInfo) => !t.archived && t.status.state === 'blocked' && t.status.kind !== 'auth'
    const is = (name: string, ...those: string[]) => those.some((t) => t.trim().toLowerCase() === name.trim().toLowerCase())
    const here = (await superego.threads.list()).filter((t) => t.parent === leadId && asks(t) && names.some((n) => is(n, t.id, t.title)))
    const there = (await remoteThreads(leadId)).flatMap(({ label, lanes }) => lanes.flatMap(({ key, r, lane }) =>
      lane && asks(lane) && names.some((n) => is(n, key, lane.id, lane.title)) ? [named(r, label)] : []))
    return [...here.map(linkTo), ...there]
  }

  /**
   * What a decision shows (board_ask's `images`, its options' and `open`), checked: each file on this machine, as a
   * whole path (given relative to the lead's folder, whole, or from home). A page for a Browser pane is served from
   * a thread's folder only (the artifact fence): one in the lead's is given relative to it; one in a lane's worktree
   * names the lane (`thread`) whose folder serves it. Anything not there, or a page in neither, is refused, saying why.
   */
  async function lookOf(leadId: string, images: readonly string[], options: readonly (string | undefined)[], opening: DecisionOpen | undefined) {
    const lead = await superego.threads.get(leadId)
    const problems: string[] = []
    const checked = async (path: string) => {
      const found = await fileAt(wholePath(lead.cwd, path))
      if ('problem' in found) problems.push(found.problem)
      return 'real' in found ? found.real : path
    }
    const shots = await Promise.all(images.map(checked))
    const looks = await Promise.all(options.map((p) => p === undefined ? undefined : checked(p)))
    let open: DecisionOpen | undefined
    if (opening) {
      const { path, thread: _, ...rest } = opening.params ?? {}
      if (path !== undefined && typeof path !== 'string') problems.push('`open.params.path` must be a path')
      if (typeof path !== 'string') open = opening
      else {
        const found = await fileAt(wholePath(lead.cwd, path))
        if ('problem' in found) problems.push(found.problem)
        else if (opening.kind !== 'browser') open = { ...opening, params: { ...rest, path: found.real } }
        else {
          const folders = [lead, ...(await superego.threads.list()).filter((t) => t.parent === leadId)]
          let served: { path: string; thread?: string } | undefined
          for (const t of folders) {
            const folder = await realpath(t.cwd).catch(() => undefined)
            const within = folder && inside(folder, found.real)
            if (within) { served = { path: within, ...(t.id === leadId ? {} : { thread: t.id }) }; break }
          }
          if (!served) problems.push(`${found.real} is in neither your folder nor a lane's: a Browser pane shows a page from a thread's folder only`)
          else open = { ...opening, params: { ...rest, ...served } }
        }
      }
    }
    if (problems.length) throw new Error(`Not on the board: ${problems.join('; ')}. Give files on this machine (relative to your folder, or whole).`)
    return { images: shots, options: looks, open }
  }

  /**
   * Title a lead's thread after its plan (board_plan's title), so the project's row says what it's on, unless the user
   * titled it (`threads.rename` leaves theirs). What went wrong, for the tool's answer (and logged); nothing when it's
   * titled so already, or now, or the user's title stays.
   */
  async function retitle(leadId: string, title: string): Promise<string> {
    try {
      const thread = await superego.threads.get(leadId)
      if (thread.title !== title.trim()) await superego.threads.rename(leadId, title)
      return ''
    } catch (error) {
      console.error(`lead: titling ${leadId} after its plan failed:`, error)
      return ` Titling this thread "${title.trim()}" failed: ${message(error)}`
    }
  }

  return [
    defineTool({
      name: 'board_plan',
      description: "Replace the board's plan, drawn as a git graph: what landed on main, lanes at work branching off it, " +
        'the plan below, each lane merging into what waits on it. `title` (titles this thread too), `summary` (where it ' +
        'stands), and `waves` in order. A lane is a thread id, a queued id (the thread\'s once it starts), or a title for ' +
        'one not started (plan again with its id once it is); a string, or `{ ref, … }`:\n' +
        '- `after`: refs or titles it waits on. Left out: every lane of the wave before; `[]`: nothing.\n' +
        '- `kind: \'gate\'`: waits on the user\'s OK. Drawn "not asked yet" until board_ask with `about: [its ref]`, then ' +
        'with the question, then the answer. Passed once you plan it `landed: true`.\n' +
        '- `kind: \'scheduled\'` with `when`: waits on the world ("when the mirror has 7.1.2"); its next check is your ' +
        'schedule labelled with its title (or whose id is its ref).\n' +
        '- `title`: its name, where the thread\'s isn\'t right or the title looks like an id ("2026").\n' +
        '- `landed: true` or `{ sha }`: done outside a lane, or before the plan. Not for a lane with a review: that lands it.\n' +
        '- `review`: the pull request or Change its work lands through, when you opened it yourself or its branch has ' +
        'more than one (its URL, owner/repo#12 or #12); kept when you plan again without it; `\'none\'` unbinds it (a wrong ' +
        'one, or one opened only for CI), so it lands with lane_land. `base`: the branch it\'s to merge into, if not the ' +
        'default branch. A lane whose own branch has one review is bound to it by itself; a review lands one lane alone.\n' +
        "A lane's thread shows landed once merged (a bound lane once its review merges into its base), done once finished with nothing to land. Put what a lane waits on before it.",
      parameters: obj({
        title: opt(str()), summary: opt(str()),
        waves: arr(obj({
          title: opt(str()),
          lanes: arr(union([str({ minLength: 1 }), obj({
            ref: str({ minLength: 1 }),
            title: opt(str({ minLength: 1 })),
            after: opt(arr(str({ minLength: 1 }))),
            kind: opt(union(LANE_KINDS.map((k) => lit(k)))),
            when: opt(str()),
            landed: opt(union([lit(true), obj({ sha: str({ minLength: 1 }) })])),
            review: opt(str({ minLength: 1, description: "Its pull request's or Change's URL, owner/repo#12 or #12; 'none' unbinds it." })),
            base: opt(str({ minLength: 1, description: "The branch its review merges into, if not the repository's default branch." })),
          })])),
        })),
      }),
      async execute(args, api) {
        const leadId = leadOf(api.conversationId)
        // A lane named by its thread's id may be waited on by the thread's title, and is drawn by it at once.
        const titles: Record<string, string> = {}
        const known: Record<string, Known> = {}
        const missed: string[] = []
        for (const w of (args as PlanArgs).waves) {
          for (const lane of w.lanes) {
            const ref = (typeof lane === 'string' ? lane : lane.ref).trim()
            if (!idLike(ref)) continue
            const thread = await live(ref, true)
            if (thread) {
              titles[ref] = thread.title
              known[ref] = { title: thread.title, thread: true, ...(thread.archived ? { archived: true } : {}) }
            } else if (typeof lane === 'string' || !lane.title) {
              known[ref] = { missing: true }
              missed.push(ref)
            }
          }
        }
        const wasEmpty = await boardEmpty(leadId)
        const before = await state.get(leadId)
        const { plan, kept } = withReviews(planOf(args as PlanArgs, Date.now(), titles), before?.plan, titles)
        await keep(leadId, (s) => ({ ...s, plan }), known)
        if (wasEmpty) await showBoard(leadId)
        void poke()
        const retitled = plan.title ? await retitle(leadId, plan.title) : ''
        const lanes = plan.waves.reduce((n, w) => n + w.lanes.length, 0)
        // The review a lane was bound to before: by its thread's id, or, planned by a title, by its one lane of that title.
        const ownLanes = [...await superego.threads.list(), ...await superego.threads.list({ archived: true })].filter((t) => t.parent === leadId)
        const boundBefore = (ref: string) => {
          if (before?.reviews?.[ref]) return before.reviews[ref]
          const named = idLike(ref) ? [] : ownLanes.filter((t) => same(t.title, ref))
          return named.length === 1 ? before?.reviews?.[named[0]!.id] : undefined
        }
        const all = plan.waves.flatMap((w) => w.lanes)
        const nameOf = (l: PlanLane) => l.title ?? titles[l.ref] ?? l.ref
        // A lane landing through its review isn't landed by the plan saying so: only its merge lands it.
        const reviewed = all.flatMap((l) => {
          if (!l.landed || (l.review && same(l.review, UNBOUND))) return []
          const was = boundBefore(l.ref)
          return l.review || was ? [`${nameOf(l)} (${l.review ?? reviewName(was!)})`] : []
        })
        const unbound = all.flatMap((l) => {
          const was = l.review && same(l.review, UNBOUND) ? boundBefore(l.ref) : undefined
          return was ? [`${nameOf(l)} from ${reviewName(was)}`] : []
        })
        const unbinding = unbound.length ? ` Unbound ${listedNames(unbound)}: ${unbound.length === 1 ? 'it lands' : 'they land'} with lane_land now.` : ''
        const ignored = reviewed.length
          ? ` \`landed\` is ignored for ${listedNames(reviewed)}: ${reviewed.length === 1 ? 'it lands' : 'they land'} when ${reviewed.length === 1 ? 'its review merges' : 'their reviews merge'} into ${reviewed.length === 1 ? 'its' : 'their'} base.`
          : ''
        const carried = kept.length ? ` Kept the review${kept.length === 1 ? '' : 's'} planned before for ${listedNames(kept)}.` : ''
        const gone = missed.length
          ? ` ${missed.length === 1 ? `Thread ${missed[0]} isn't` : `Threads ${missed.join(', ')} aren't`} on this machine: drawn as ` +
            `"Thread <id>", muted. If one is a name rather than a thread, give it a \`title\`.`
          : ''
        return text(`The board shows ${plural(plan.waves.length, 'wave')}, ${plural(lanes, 'lane')}.${gone}${carried}${unbinding}${ignored}${retitled}`)
      },
    }),
    defineTool({
      name: 'board_ask',
      description: 'Put a decision on the board and at the end of this thread, its options picked by number or answered ' +
        'in words. Doesn\'t wait: the answer comes as a message, "Decision D9: <question> → <answer>". `about`: the ' +
        'lanes it concerns (ids or titles); refused while one waits on its own question. `question`: Markdown, the ' +
        'question its last paragraph. `images`: screenshots before and after, or a PNG diagram; an option\'s `image`: how ' +
        'it looks; `open`: a pane opened from it, as show_ui\'s open block (kind "browser" for a mockup page, "editor" ' +
        'for a file). Paths are files on this machine, relative to your folder or whole (lane_read lists a lane\'s); a ' +
        'browser page must be in your folder or a lane\'s. A missing file is refused. `weight`: direction, if the answer ' +
        'changes where the project goes. `replaces`: a decision of the user\'s the answer would replace.',
      parameters: obj({
        question: str({ minLength: 1 }),
        options: arr(union([str({ minLength: 1 }), obj({
          label: str({ minLength: 1 }), description: opt(str()),
          image: opt(str({ minLength: 1, description: "This option's screenshot: a path." })),
        })]), { maxItems: OPTIONS }),
        about: opt(arr(str())),
        weight: opt(union([lit('direction'), lit('notable')])),
        once: opt(bool({ description: 'A go-ahead for this one occasion ("Land it now?"), not how things are from here on.' })),
        replaces: opt(str({ minLength: 1, description: 'D9' })),
        images: opt(arr(str({ minLength: 1 }), { maxItems: DECISION_IMAGES, description: 'Screenshots of what it is about: paths.' })),
        open: opt(obj({
          label: str({ minLength: 1 }), kind: str({ minLength: 1 }),
          params: opt(obj({}, { open: true, description: "That kind's params, as pane_open takes them ({ path } for browser or editor)." })),
        })),
      }),
      async execute({ question, options, about: concerns, weight, once, replaces, images, open: opening }, api) {
        const leadId = leadOf(api.conversationId)
        const look = await lookOf(leadId, images ?? [], options.map((o) => typeof o === 'string' ? undefined : o.image), opening as DecisionOpen | undefined)
        // A lane asking the user itself is asked on the board already: one question, answered once.
        const asking = await lanesAsking(leadId, concerns ?? [])
        if (asking.length) {
          throw new Error(`${listedNames(asking)} ${asking.length === 1 ? 'waits' : 'wait'} on the user's answer to ${asking.length === 1 ? 'its own question' : 'their own questions'}, ` +
            "on the board already (on its row, and in the lane): that's where it's answered, and you're told how. Don't ask it again. " +
            'To pass on what you know, lane_send it; ask about it once its question is answered.')
        }
        const wasEmpty = await boardEmpty(leadId)
        const decision = await superego.dispatch('decisions.ask', {
          thread: leadId, call: api.callId, question, about: concerns ?? [], ...(weight ? { weight } : {}), ...(replaces ? { replaces } : {}),
          ...(once || isGo((await state.get(leadId))?.plan, concerns ?? []) ? { once: true } : {}),
          options: options.map((o, i) => typeof o === 'string' ? { label: o } : {
            label: o.label, ...(o.description ? { description: o.description } : {}), ...(look.options[i] ? { image: look.options[i] } : {}),
          }),
          ...(look.images.length ? { images: look.images } : {}), ...(look.open ? { open: look.open } : {}),
        }) as AskedDecision
        await keep(leadId)
        if (wasEmpty) await showBoard(leadId)
        return text(`Decision ${nameOf(decision)} is on the board, and at the end of this thread. The user's answer comes as a message. ` +
          "Don't repeat the question in your reply or ask it again: say it's on the board.")
      },
    }),
    defineTool({
      name: 'board_close',
      description: 'Close a decision you asked that was settled elsewhere or is moot: shown closed, with `note`.',
      parameters: obj({ id: str({ minLength: 1, description: 'D9' }), note: opt(str()) }),
      async execute({ id, note }, api) {
        const leadId = leadOf(api.conversationId)
        const open = (await asked.of(leadId)).find((d) => d.id === id || nameOf(d).toLowerCase() === id.trim().toLowerCase())
        if (!open) throw new Error(`No decision ${id} on the board`)
        if (open.answer) return text(`Decision ${nameOf(open)} was already answered: ${open.answer.text}`)
        await superego.dispatch('decisions.close', { thread: leadId, id: open.id, note: note?.trim() || 'Settled' })
        await keep(leadId)
        return text(`Closed decision ${nameOf(open)}.`)
      },
    }),
    defineTool({
      name: 'board_clear',
      description: 'Clear settled reports, answered decisions and the plan off the board (it keeps the plan as a line). ' +
        'Running lanes and open questions stay. Empty, the board closes if it opened for your work, saying so in this thread.',
      parameters: obj({}),
      async execute(_, api) {
        const { reports, decisions, plan } = await clear(leadOf(api.conversationId))
        const what = [reports && plural(reports, 'report'), decisions && plural(decisions, 'answered decision'), plan && 'the plan'].filter(Boolean)
        return text(what.length ? `Cleared ${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]} from the board.` : 'Nothing to clear.')
      },
    }),
  ]
}
