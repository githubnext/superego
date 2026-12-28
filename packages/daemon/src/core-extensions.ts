// The core's own agent parts, as extensions like any other: each optional (but Markdown), so a machine can turn it off
// and a profile can do without it. Set up first, through the same API as the bundled ones.
import { CompactionTask, defineExtension, defineTool, GenerationTask, hook, section, type Agent } from '@earendil-works/pi-durable'
import { createEditTool, createReadTool, createWriteTool, type ImageProcessor } from '@earendil-works/pi-durable/tools'
import { int, obj, opt, PANE_READ, str, type Json, type Pane } from '@superegotools/protocol'
import { agentsInstructions } from './agents-md.ts'
import { agentBashTool } from './agent-shell.ts'
import type { DaemonExtension } from './extension.ts'
import { describe, IMAGE_OMITTED, mb, REQUEST_SHRUNK, type OmittedImage, type ShrunkRequest } from './model-images.ts'
import { nativeWriter, type Writers } from './profile-writes.ts'
import { leaner } from './request-budget.ts'
import { paneList, panesBlock, selectionBlock, staleOf, type PaneKinds } from './pane-context.ts'
import { actText, type PaneAsk } from './pane-acts.ts'

/** How the window shows an agent's messages (Markdown.tsx), so it writes for that. */
const MARKDOWN_PROMPT = [
  'Your messages show as GitHub-flavoured Markdown: tables, task lists and strikethrough render; raw HTML doesn\'t.',
  'Tag every fenced code block\'s language (```ts, ```bash, ```diff, …) to highlight it.',
].join('\n')

/** How the agent names a pane in a message, for the window to draw it as one to open (links.tsx's `pane:` links). */
export const PANE_LINKS = 'Naming one that takes no params to the user, link it as `[its name](pane:<kind>)` (`[Changes](pane:diff)`): a click opens it beside the thread, or brings it forward.'

/** What the agent's told of the blocks a message may come with, about the panes beside it (pane-context.ts). */
export const PANE_BLOCKS = 'A message may come with a <panes_open> block (what is open beside the thread as it was sent: metadata, not what they show) and a <selection> block (lines the user had selected in a pane as they sent it: what "this" refers to). Both are the window\'s, not the user\'s words.'

/**
 * What an open pane of a kind can be asked, after its params in the kinds the agent is told of: read with pane_read,
 * and its acts for pane_act, each with what it takes; and where those don't reach it, what its owner says does instead
 * (`instead`). A private kind is told only the last; one that says nothing, nothing.
 */
export function canDo(kind: PaneKinds[number]): string {
  const acts = kind.private ? [] : Object.entries(kind.acts ?? {}).map(([name, act]) => `${name} ${act.about}`)
  const parts = [!kind.private && kind.read && `pane_read: ${kind.read}`, acts.length && `pane_act ${acts.join('; ')}`, kind.instead && `Not pane_read: ${kind.instead}`].filter(Boolean)
  return parts.length ? `. ${parts.join('. ')}` : ''
}

/** What to say of what else a kept pane can do, after keeping it: its acts, if it has any. */
const actsOf = (kinds: PaneKinds, kind: string) => {
  const acts = Object.keys(kinds.find((k) => k.kind === kind)?.acts ?? {})
  return acts.length ? ` To show a place in it, pane_act ${acts.map((a) => `"${a}"`).join(' or ')}.` : ''
}

/** What an editor pane's `reveal` takes (the window's EditorPane does it). */
export const EDITOR_REVEAL = obj({ line: int({ minimum: 1 }), to: opt(int({ minimum: 1 })), path: opt(str({ minLength: 1 })) })

/** What a thread's transcript says of the images left out of what its model was sent (see model-images.ts). */
export function omittedNote(omitted: readonly OmittedImage[]) {
  const asked = omitted.some((image) => image.refused) ? `Asked it again without ${omitted.length === 1 ? 'it' : 'them'}.` : ''
  if (omitted.length === 1) return [`Left an image out of what the model is sent (${describe(omitted[0]!)}): ${omitted[0]!.reason}.`, asked].filter(Boolean).join(' ')
  return [`Left ${omitted.length} images out of what the model is sent:`, ...omitted.map((image) => `- ${describe(image)}: ${image.reason}`), asked].filter(Boolean).join('\n')
}

/** What a thread's transcript says when its provider refused a request as too large, and the budget it learned. */
export function shrunkNote({ provider, bytes, limit }: ShrunkRequest) {
  return `${provider} refused a request of ${mb(bytes)} as too large. Asked it again with older images and tool output left out: requests to it are kept within ${mb(limit)} from now on.`
}

/**
 * What a thread's agent is told of the extensions it doesn't have, and why, so it can tell the user who asks for what
 * one brings rather than only that it can't. Nothing when it has them all.
 */
export function leftOutPrompt(left: readonly { extension: string; why: string }[]) {
  if (!left.length) return undefined
  return [
    "Extensions this thread lacks, and why. If the user wants what one brings, tell them how to get it: switch it on in Settings → Extensions & MCP, drop it from the profile's without (a profile extending another can set its own; `without: []` for none), or start a thread with a profile that has it.",
    ...left.map(({ extension, why }) => `- ${extension}: ${why}`),
  ].join('\n')
}

/** An extension a thread's agent can load (ExtensionAbout.load), as extension-host's `loadable` says it. */
export type Loadable = { name: string; title?: string; description?: string; tools: string[]; sections?: string[]; loaded: boolean }

function visibleLoadable(list: readonly Loadable[], agent: Pick<Agent, 'tools' | 'deferred'>): Loadable[] {
  const known = new Set([...agent.tools, ...agent.deferred].map((t) => t.name))
  return list.flatMap((e) => {
    const tools = e.tools.filter((t) => known.has(t))
    return tools.length ? [{ ...e, tools }] : []
  })
}

/** What a thread's agent is told of the extensions it can load and hasn't: a line each. Nothing when there are none. */
export function loadablePrompt(extensions: readonly Loadable[]) {
  const left = extensions.filter((e) => !e.loaded)
  if (!left.length) return undefined
  return [
    'Extensions to load with load_extension when the work calls for one:',
    ...left.map((e) => `- ${e.name}${e.title && e.title.toLowerCase() !== e.name ? ` (${e.title})` : ''}: ${e.description ?? `tools ${e.tools.join(', ')}`}`),
  ].join('\n')
}

/** `read`, `write`, `edit` and `bash` (pi-durable's coding tools), `bash` kept from hanging (agent-shell.ts). */
export function codingTools(images?: ImageProcessor, writers?: Writers) {
  return defineExtension({ name: 'coding-tools', tools: [createReadTool(images ? { images } : {}), nativeWriter(createWriteTool(), writers), nativeWriter(createEditTool(), writers), agentBashTool()] })
}

/**
 * What `<panes_open>` block each thread was last sent, so the same again isn't: forgotten as its conversation is compacted
 * (the block may be summarized away) or the thread archived.
 */
function panesTold() {
  const told = new Map<string, string>()
  return {
    /** Whether `block` is new to the thread: then it's kept as what it was told. */
    fresh(thread: string, block: string | undefined) {
      if (!block) { told.delete(thread); return false }
      if (told.get(thread) === block) return false
      told.set(thread, block)
      return true
    },
    forget(thread: string) { told.delete(thread) },
  }
}

export function coreExtensions({ writers, agentsDir, where, panesOf, panesIn, leftOut, loadable, openPane, act, images, note, lean }: {
  /** The folder agents share: standing instructions in its AGENTS.md (see agents-md.ts). */
  agentsDir: string
  writers: Writers
  /** Where the agent runs, when the user's window is on another computer (see where.ts); nothing on one computer. */
  where(): string | undefined
  /** The pane kinds a thread's agent is told of: what each shows, and what of an open one is safe to tell. */
  panesOf(thread: string): PaneKinds
  /** The panes open beside a thread (mounted), in order, and the one in front; with its folder. */
  panesIn(thread: string): { cwd: string; panes: Pane[]; front?: string } | undefined
  /** The extensions here a thread doesn't have, and why. */
  leftOut(thread: string): { extension: string; why: string }[]
  /** The extensions a thread's agent can load, with its agent's tools offered now (`offered`). */
  loadable(thread: string, offered: readonly { name: string }[]): Loadable[]
  /** Open a pane beside a thread, or keep the one that shows the same already (`reused`). */
  openPane(thread: string, pane: Omit<Pane, 'id'>, how: { agents: true }): Promise<{ pane: Pane; reused: boolean; left: string[] }>
  /** Read or act in a thread's open pane, in the window that draws it (pane-acts.ts). */
  act(ask: PaneAsk): Promise<{ text: string; rev?: string; shown?: boolean }>
  /** What fits the images `read` gives the model. */
  images: ImageProcessor
  /** Say a line in a thread's transcript, for the user. */
  note(thread: string, text: string): Promise<void>
  /** Whether a thread is sent lean (`ThreadMeta.lean`). */
  lean(thread: string): boolean
}): DaemonExtension[] {
  // Panes: the agent opens them beside its thread (a file, another thread, an extension's or a profile's own), from the
  // kinds its instructions list.
  const panesPart = defineExtension({
    name: 'panes',
    tools: [defineTool({
      name: 'pane_open',
      description: 'Open a pane beside the conversation for the user: a kind listed under panes, with its params.',
      parameters: obj({ kind: str({ minLength: 1 }), title: opt(str()), params: opt(obj({}, { open: true, description: 'What the pane shows, as an object: { "path": "notes/a.md" }, not a string of JSON.' })) }),
      async execute({ kind, title, params }, api) {
        // Only the kinds this thread is told of: another (its extension off, or gone without) would be kept but not drawn.
        const kinds = panesOf(String(api.conversationId))
        if (!kinds.some((k) => k.kind === kind)) throw new Error(`There is no "${kind}" pane here. The kinds there are: ${kinds.map((k) => `"${k.kind}"`).join(', ')}.`)
        const { pane, reused, left } = await openPane(String(api.conversationId), { kind, ...(title ? { title } : {}), ...(params !== undefined ? { params: params as Json } : {}), by: 'agent' }, { agents: true })
        const text = !reused ? `Opened the ${kind} pane (${pane.id}).`
          : left.length ? `The ${kind} pane ${pane.id} shows that already: kept it as it was, not opened again (nor brought forward). Nothing moved there: ${left.map((p) => `"${p}"`).join(', ')} not taken in.${actsOf(kinds, kind) || ' Its kind offers no act to show a place in it.'}`
          : `The ${kind} pane ${pane.id} shows that already: kept it, not opened again (nor brought forward).${actsOf(kinds, kind)}`
        return { output: [{ type: 'text', text }] }
      },
    }), defineTool({
      name: 'pane_list',
      description: 'List the panes open beside this thread now: id, kind, and what of each is safe to tell (not what it shows), a page at a time.',
      parameters: obj({ offset: opt(int({ minimum: 0 })), limit: opt(int({ minimum: 1, maximum: 50 })) }),
      async execute({ offset, limit }, api) {
        const thread = String(api.conversationId)
        const open = panesIn(thread)
        const text = open ? paneList({ ...open, kinds: panesOf(thread), ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}) }) : 'No panes are open beside this thread.'
        return { output: [{ type: 'text', text }] }
      },
    }), defineTool({
      name: 'pane_read',
      description: "Read what an open pane shows now, where its kind allows it (those listed under panes with pane_read): where it is, what's on screen, whether it has unsaved edits, and its rev. Not a private pane's, nor another thread's.",
      parameters: obj({ pane: str({ minLength: 1, description: 'The pane, by its id (from <panes_open> or pane_list).' }) }),
      async execute({ pane }, api) {
        const done = await act({ thread: String(api.conversationId), pane, act: PANE_READ, by: 'agent' })
        return { output: [{ type: 'text', text: actText(PANE_READ, done) }] }
      },
    }), defineTool({
      name: 'pane_act',
      description: "Act in an open pane, as its kind allows (the acts listed under panes): each shows something in the user's window (`reveal` a place in an editor, Changes or a folder; `select` a process), marked, without taking their keyboard or opening another pane. Refused, and nothing done, when the pane has unsaved edits, the user is working in it, it shows a newer version than `rev`, or no window draws it.",
      parameters: obj({
        pane: str({ minLength: 1, description: 'The pane, by its id.' }),
        act: str({ minLength: 1, description: 'One of the acts its kind lists: "reveal".' }),
        args: opt(obj({}, { open: true, description: 'What the act takes, as its kind lists it: { "line": 40, "to": 52 }.' })),
        rev: opt(str({ description: "The rev pane_read gave: refused as stale if the pane shows another version now." })),
      }),
      async execute({ pane, act: name, args, rev }, api) {
        const done = await act({ thread: String(api.conversationId), pane, act: name, by: 'agent', ...(args !== undefined ? { args: args as Json } : {}), ...(rev ? { rev } : {}) })
        return { output: [{ type: 'text', text: actText(name, done) }] }
      },
    })],
    // A compaction may summarize away what the agent was told of the panes: the next message says it again.
    hooks: [hook(CompactionTask, { beforeCompact(_compaction, api) { toldPanes.forget(String(api.conversationId)) } })],
    sections: [section('panes', ({ conversationId }) => {
      const kinds = panesOf(String(conversationId))
      return [
        `Pane kinds for pane_open, with their params:\n${kinds.map((k) => `- "${k.kind}": ${k.about}${canDo(k)}`).join('\n')}`,
        PANE_LINKS,
        PANE_BLOCKS,
      ].join('\n')
    })],
  })
  const toldPanes = panesTold()
  return [
    { name: 'coding-tools', version: '1.0.0', api: '^5', title: 'Coding tools', group: 'agent', core: true, description: 'Read, write and edit files, and run commands.', setup: (s) => s.agent(codingTools(images, writers)) },
    {
      // An image the model was refused is left out of what it's sent from then on, and a request its provider refused as
      // too large is asked again smaller: the user is told, in the thread. A lean thread is sent only its newest images.
      name: 'model-images', version: '1.0.0', api: '^5', title: 'Images for the model', description: 'Say in the thread when an image is left out of what the model is sent.', required: true,
      setup: (s) => s.agent(defineExtension({
        name: 'model-images',
        hooks: [hook(GenerationTask, {
          beforeRequest({ messages }, api) {
            const thread = s.threads.of(Number(api.conversationId))
            return thread && lean(thread) ? { messages: leaner(messages) } : undefined
          },
          async afterResponse(message, api) {
            const omitted = (message.diagnostics ?? []).filter((d) => d.type === IMAGE_OMITTED).map((d) => d.details as OmittedImage)
            const shrunk = (message.diagnostics ?? []).filter((d) => d.type === REQUEST_SHRUNK).map((d) => d.details as ShrunkRequest)
            const thread = omitted.length || shrunk.length ? s.threads.of(Number(api.conversationId)) : undefined
            if (thread && omitted.length) await note(thread, omittedNote(omitted))
            if (thread) for (const one of shrunk) await note(thread, shrunkNote(one))
          },
        })],
      })),
    },
    {
      // How messages show is the window's, not something to turn off.
      name: 'markdown', version: '1.0.0', api: '^5', title: 'Markdown', description: 'Know how the thread shows messages, and write for it.', required: true,
      setup: (s) => s.agent(defineExtension({ name: 'markdown', sections: [section('markdown', () => MARKDOWN_PROMPT)] })),
    },
    {
      // Which computer the agent is on, next to the user's, is a fact of its world, not something to turn off.
      name: 'where', version: '1.0.0', api: '^5', title: 'Where it runs', description: 'Know when the user\'s window is on another computer than the agent.', required: true,
      setup: (s) => s.agent(defineExtension({ name: 'where', sections: [section('where', () => where())] })),
    },
    {
      // What the agent can't do here, and why, is a fact of its world too: it's how the user finds out.
      name: 'left-out', version: '1.0.0', api: '^5', title: 'Left out', description: "Know which extensions a thread doesn't have, and why.", required: true,
      setup: (s) => s.agent(defineExtension({ name: 'left-out', sections: [section('left_out', ({ conversationId }) => leftOutPrompt(leftOut(String(conversationId))))] })),
    },
    {
      // Loading an extension on request is how the agent gets what most extensions give: part of what an agent is.
      name: 'load-extension', version: '1.0.0', api: '^5', title: 'Extensions on request', description: 'Load an extension\'s tools and instructions when the work calls for them.', required: true,
      setup: (s) => s.agent(defineExtension({
        name: 'load-extension',
        tools: [defineTool({
          name: 'load_extension',
          description: 'Load an extension listed under extensions_to_load: its tools and instructions are yours from your next step, for the rest of this thread.',
          parameters: obj({ name: str({ minLength: 1, description: 'The extension, by its name in that list: "browser".' }) }),
          async execute({ name }, api, context) {
            const thread = String(api.conversationId)
            const all = loadable(thread, [])
            const visible = visibleLoadable(all, await api.agent(context))
            const found = visible.find((e) => e.name === name)
            if (!found) {
              if (all.some((e) => e.name === name)) throw new Error(`${name} isn't available in this thread.`)
              const missing = leftOut(thread).find((l) => l.extension === name)
              if (missing) throw new Error(`This thread doesn't have ${name}: ${missing.why}.`)
              throw new Error(`There is no extension ${name} to load. Those there are: ${visible.map((e) => e.name).join(', ') || 'none'}.`)
            }
            const sections = found.sections?.length ? found.sections : undefined
            return {
              output: [{ type: 'text', text: `Loaded ${name}: ${found.tools.join(', ')}.` }],
              ...(sections ? { details: { sections } } : {}),
              control: { addTools: found.tools },
            }
          },
        })],
        sections: [section('extensions_to_load', ({ conversationId, agent }) =>
          loadablePrompt(visibleLoadable(loadable(String(conversationId), agent.tools), agent)),
        )],
      })),
    },
    {
      name: 'panes', version: '1.1.0', api: '^5.95', title: 'Panes', group: 'beside', core: true, description: 'Files, other threads and the kinds extensions add, opened in panes.',
      // The window's built-in kinds (its panes.tsx); extensions describe their own (git's Changes, browser's).
      panes: {
        editor: {
          about: '{ path }: a file, for the user to read and edit', shares: ['path'], key: ['path'],
          read: "the file it shows, the lines on screen and selected, whether it has unsaved edits, and its rev",
          acts: { reveal: { about: "{ line, to?, path? }: show lines line–to, marked (path: another file, shown in it instead)", params: EDITOR_REVEAL } },
          resume: { about: 'the line at the top of the file, found again by its text when the file changed', replaces: ['line'] },
        },
        thread: { about: '{ thread }: another conversation', shares: ['thread', 'machine'], key: ['thread', 'machine'], resume: { about: 'the message at the top, or its end' } },
      },
      setup: (s) => {
        s.agent(panesPart)
        s.thread({ archived(thread) { toldPanes.forget(thread.id) } })
        // A message from a window goes with what's open beside its thread (as that window showed it: the pane last worked
        // in, those on screen) when that's changed since the thread was last told, or its conversation was compacted; and
        // with the lines selected in a pane there, always. One no window sent (an extension's, a lane's report) goes
        // without, and tells the thread nothing: the next from a window says what changed meanwhile.
        s.beforeSend(async ({ thread, content, view }) => {
          if (!view) return undefined
          const open = panesIn(thread.id) ?? { cwd: thread.cwd, panes: thread.panes ?? [], ...(thread.pane ? { front: thread.pane } : {}) }
          const blocks: { type: 'text'; text: string }[] = []
          const said = panesBlock({ ...open, kinds: panesOf(thread.id), view })
          if (toldPanes.fresh(thread.id, said)) blocks.push({ type: 'text', text: said! })
          const selection = view.selection
          if (selection) {
            const checked = await staleOf(selection, open.panes, open.cwd).catch((error: Error) => {
              console.error(`Checking thread ${thread.id}'s selection against ${selection.path} failed`, error)
              return `couldn't check it against the file: ${error.message}`
            })
            // The window's reason and the daemon's may be the same (its pane closed): said once.
            const stale = [...new Set([selection.stale, checked].filter((why): why is string => Boolean(why)))]
            const kind = open.panes.find((p) => p.id === selection.pane)?.kind
            blocks.push({ type: 'text', text: selectionBlock(selection, { ...(kind ? { kind } : {}), cwd: open.cwd, stale, busy: thread.status.state === 'working' }) })
          }
          return blocks.length ? [...content, ...blocks] : undefined
        })
      },
    },
    {
      name: 'agents-md', version: '1.0.0', api: '^5', title: 'AGENTS.md', group: 'agent', core: true, description: 'Follow the standing instructions in AGENTS.md files.',
      setup: (s) => s.agent(defineExtension({ name: 'agents-md', sections: [section('agents_md', async ({ env }) => agentsInstructions(agentsDir, env?.cwd))] })),
    },
  ]
}
