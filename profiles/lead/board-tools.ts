// Lead's board_* tools: planning waves (board_plan), putting decisions to the user (board_ask, with checked
// screenshots and panes), closing decisions (board_close), and clearing settled work (board_clear).
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { relative, resolve, sep } from 'node:path'
import {
  arr, defineTool, lit, obj, opt, str, union,
  type DaemonApi, type ThreadInfo,
} from 'superego'
import {
  LANE_KINDS, type Decision, type DecisionOpen, type Known, type Plan,
} from './shared.ts'
import { planOf, type PlanArgs } from './graph.ts'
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
  decisions?: Decision[]
}

export type BoardToolsDeps<S extends BoardToolsState> = {
  superego: DaemonApi
  leadOf(conversationId: number): string
  state: { get(leadId: string): Promise<S | undefined> }
  keep(leadId: string, edit?: (s: S) => S, known?: Record<string, Known>): Promise<S | undefined>
  clear(leadId: string): Promise<{ reports: number; decisions: number; plan: boolean }>
  boardEmpty(leadId: string): Promise<boolean>
  showBoard(leadId: string): Promise<void>
  poke(): unknown
  live(id: string, archived?: boolean): Promise<ThreadInfo | undefined>
  remoteThreads(leadId: string): Promise<Array<{ label: string; lanes: Array<{ key: string; r: Remote; lane: ThreadInfo | undefined }> }>>
}

export function createBoardTools<S extends BoardToolsState>({
  superego, leadOf, state, keep, clear, boardEmpty, showBoard, poke, live, remoteThreads,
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
      description: "Lay out the work on the board, the user's overview, drawn as a git graph: what landed on main, the " +
        'lanes at work branching off it, and the plan below, each lane merging into what waits on it. A title, a line on ' +
        'where it stands, and the waves in order, each with its lanes. A lane is a thread id, a queued start\'s id (it ' +
        'becomes the thread\'s as it starts), or a short title for one not started yet (plan again with its id once it ' +
        'is); as a string, or `{ ref, … }` to say more:\n' +
        '- `after`: the lanes it waits on (refs or titles). Left out, it waits on every lane of the wave before; `[]`, on ' +
        'nothing. Name what each waits on rather than putting odds and ends in a catch-all wave.\n' +
        '- `kind: \'gate\'`: it waits on the user\'s OK (a push, a release). Drawn "not asked yet" until you board_ask ' +
        'about it (`about: [its ref]`); the question is drawn on it, and once answered it shows decided, the answer under it. ' +
        "It's passed when you say so: plan it again with `landed: true` once it's through.\n" +
        '- `kind: \'scheduled\'` with `when`: it waits on the world ("when the mirror has 7.1.2"); its next check comes ' +
        'from your schedule whose label is its title (or whose id is its ref).\n' +
        '- `title`: its name, where the thread\'s isn\'t right (or for a title that looks like an id: "2026").\n' +
        '- `landed: true` (or `{ sha }`): done outside a lane (a step of your own, release notes), or before the plan.\n' +
        "A lane's thread shows landed by itself once its work is merged; done once it finished with nothing to land. " +
        'What a lane waits on comes before it in the plan. Replaces the last plan.',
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
        const plan = planOf(args as PlanArgs, Date.now(), titles)
        await keep(leadId, (s) => ({ ...s, plan }), known)
        if (wasEmpty) await showBoard(leadId)
        void poke()
        const retitled = plan.title ? await retitle(leadId, plan.title) : ''
        const lanes = plan.waves.reduce((n, w) => n + w.lanes.length, 0)
        const gone = missed.length
          ? ` ${missed.length === 1 ? `Thread ${missed[0]} isn't` : `Threads ${missed.join(', ')} aren't`} on this machine: drawn as ` +
            `"Thread <id>", muted. If one is a name rather than a thread, give it a \`title\`.`
          : ''
        return text(`The board shows ${plural(plan.waves.length, 'wave')}, ${plural(lanes, 'lane')}.${gone}${retitled}`)
      },
    }),
    defineTool({
      name: 'board_ask',
      description: 'Put a decision to the user on the board, with options they pick by number (or answer in words). ' +
        "It doesn't wait: their answer comes as a message, \"Decision <id>: <question> → <answer>\". `about`: the lanes " +
        'it concerns (ids or titles). This is the one place it\'s asked: the board draws it, and so does the end of ' +
        'your thread, one question answered in either. Don\'t write the question out again in your message or ' +
        'ask it again with ask_user: say it\'s on the board. A lane waiting on its own question is asked on the board ' +
        'already: don\'t ask it again.\n' +
        '`question` is Markdown: what changes, what\'s settled, the review, then the question as its last paragraph.\n' +
        'Every decision shows what it\'s about, so the user needn\'t go looking: `images`, screenshots of the UI before ' +
        'and after, or a diagram of what changed (a PNG) where there\'s no UI; each option\'s `image`, how that option ' +
        'looks (A/B/C side by side); `open`, a pane the user ' +
        'opens from it, as show_ui\'s open block: the mockup page ({ label: "Open the mockups", kind: "browser", params: ' +
        '{ path } }) or a file (kind "editor"). Paths are files on this machine: relative to your folder, whole, or a ' +
        'lane\'s (lane_read lists the screenshots a lane showed, whole paths to pass on; a page in a lane\'s worktree is ' +
        'shown from its folder). Each is checked here: one that isn\'t there is refused.',
      parameters: obj({
        question: str({ minLength: 1 }),
        options: arr(union([str({ minLength: 1 }), obj({
          label: str({ minLength: 1 }), description: opt(str()),
          image: opt(str({ minLength: 1, description: 'A screenshot of this option: a path on this machine.' })),
        })]), { maxItems: OPTIONS }),
        about: opt(arr(str())),
        images: opt(arr(str({ minLength: 1 }), { maxItems: DECISION_IMAGES, description: 'Screenshots of what the decision is about: paths on this machine.' })),
        open: opt(obj({
          label: str({ minLength: 1 }), kind: str({ minLength: 1 }),
          params: opt(obj({}, { open: true, description: "That kind's params, as pane_open takes them ({ path } for a browser page or an editor)." })),
        })),
      }),
      async execute({ question, options, about: concerns, images, open: opening }, api) {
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
        const id = randomUUID().replaceAll('-', '')
        const decision: Decision = {
          id, question, about: concerns ?? [], at: Date.now(), call: api.callId,
          options: options.map((o, i) => typeof o === 'string' ? { label: o } : {
            label: o.label, ...(o.description ? { description: o.description } : {}), ...(look.options[i] ? { image: look.options[i] } : {}),
          }),
          ...(look.images.length ? { images: look.images } : {}), ...(look.open ? { open: look.open } : {}),
        }
        await keep(leadId, (s) => ({ ...s, decisions: [...(s.decisions ?? []), decision] }))
        if (wasEmpty) await showBoard(leadId)
        return text(`Decision ${id} is on the board, and at the end of this thread. The user's answer comes as a message. ` +
          "Don't repeat the question in your reply or ask it again: say it's on the board.")
      },
    }),
    defineTool({
      name: 'board_close',
      description: 'Close a decision on the board that was settled in chat or no longer matters: shown answered, with the note.',
      parameters: obj({ id: str(), note: opt(str()) }),
      async execute({ id, note }, api) {
        const leadId = leadOf(api.conversationId)
        const asked = (await state.get(leadId))?.decisions?.find((d) => d.id === id)
        if (!asked) throw new Error(`No decision ${id} on the board`)
        if (asked.answer) return text(`Decision ${id} was already answered: ${asked.answer.text}`)
        await keep(leadId, (s) => ({
          ...s, decisions: (s.decisions ?? []).map((d) => d.id === id ? { ...d, answer: { text: note?.trim() || 'Settled', at: Date.now(), by: 'lead' as const } } : d),
        }))
        return text(`Closed decision ${id}.`)
      },
    }),
    defineTool({
      name: 'board_clear',
      description: 'Clear the board once the work is done: settled reports, answered decisions and the plan. Running lanes and open questions stay.',
      parameters: obj({}),
      async execute(_, api) {
        const { reports, decisions, plan } = await clear(leadOf(api.conversationId))
        const what = [reports && plural(reports, 'report'), decisions && plural(decisions, 'answered decision'), plan && 'the plan'].filter(Boolean)
        return text(what.length ? `Cleared ${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0]} from the board.` : 'Nothing to clear.')
      },
    }),
  ]
}
