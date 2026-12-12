// worktrees, UI half: a thread's branch among the title bar's chips and as a mark on its row in the sidebar, and the New
// thread dialog's "in a worktree of its own" checkbox (sent as `options.worktrees`; a thread started beside one in a
// worktree starts in one too). On Home, Uncommitted worktrees: threads whose worktree had changes left uncommitted as
// their last run ended; Commit… asks the Superego agent to have the thread commit them. On a project's page, how many
// of its worktrees are so, among the header's facts.
import { defineUiExtension, factsOf, HeaderChip, HomeRow, HomeSection, ProjectFact, ThreadBadge, useAllThreads, useHomeAsk, useSelection, type MachineEntry, type NewThreadFieldProps, type ProjectSlotProps, type SlotProps } from '@superegotools/app/ui'
import type { ThreadInfo } from '@superegotools/protocol'
import { GitBranchIcon } from '@superegotools/ui'
import './styles.css'
import { about, type Worktree } from './shared.ts'

const treeOf = (thread: ThreadInfo) => factsOf<Worktree>(thread, about)

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.slot('header.chips', Branch)
    superego.slot('thread.badge', BranchMark)
    superego.slot('home.section', Uncommitted, { order: 40 })
    superego.slot('project.facts', ProjectUncommitted, { order: 20 })
    superego.newThreadField({ component: InWorktree, from: (thread) => treeOf(thread) ? true : undefined })
  },
})

/** The branch it works on, its worktree's path on hover. */
function Branch({ thread }: SlotProps['header.chips']) {
  const tree = treeOf(thread)
  if (!tree) return null
  return <HeaderChip title={`${tree.branch}\n${tree.path}`}>{tree.branch}</HeaderChip>
}

/** On its row in the sidebar: that it has a branch of its own, named on hover; nothing once archiving removed it. */
export function BranchMark({ thread }: SlotProps['thread.badge']) {
  const tree = treeOf(thread)
  if (!tree || tree.removed) return null
  return <ThreadBadge label={`on branch ${tree.branch}`} title={tree.branch}><GitBranchIcon size={12} aria-hidden /></ThreadBadge>
}

/** In a repository: the checkout itself, or a worktree of its own. */
function InWorktree({ value, onChange }: NewThreadFieldProps) {
  return (
    <label className="worktrees-check">
      <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked ? true : undefined)} />
      <span>In a worktree of its own <em>(in a git repository: a new branch, apart from the checkout)</em></span>
    </label>
  )
}

/** The threads (on these machines) whose worktree has uncommitted changes, the latest first. */
export function uncommitted(machines: readonly MachineEntry[], threads: Record<string, readonly ThreadInfo[] | undefined>) {
  return machines.flatMap((machine) => (threads[machine.id] ?? []).flatMap((thread) => {
    const tree = treeOf(thread)
    return tree && !tree.removed && tree.dirty ? [{ machine, thread, tree, dirty: tree.dirty }] : []
  })).sort((a, b) => b.thread.activeAt - a.thread.activeAt)
}

/** On a project's page: how many of its worktrees (on any of its machines) have changes left uncommitted, their branches on hover. */
export function ProjectUncommitted({ project, machines }: ProjectSlotProps) {
  const list = uncommitted(machines, useAllThreads()).filter(({ thread }) => thread.project.id === project.id)
  if (!list.length) return null
  return <ProjectFact tone="warn" title={list.map(({ tree, dirty }) => `${tree.branch}: ${dirty === 1 ? '1 file' : `${dirty} files`}`).join(', ')}>± {list.length} uncommitted</ProjectFact>
}

/** On Home: worktrees with changes left uncommitted, each going to its thread; nothing when all are clean. */
function Uncommitted({ machines }: SlotProps['home.section']) {
  const threads = useAllThreads()
  const { select } = useSelection()
  const ask = useHomeAsk()
  const list = uncommitted(machines, threads)
  if (!list.length) return null
  return (
    <HomeSection title="Uncommitted worktrees" chip="uncommitted" icon={<GitBranchIcon size={12} />} count={list.length}>
      {list.map(({ machine, thread, tree, dirty }) => (
        <HomeRow key={`${machine.id}/${thread.id}`} glyph={<GitBranchIcon size={13} />} title={tree.branch} detail={thread.title}
          meta={dirty === 1 ? '1 file' : `${dirty} files`} tooltip={tree.path} onClick={() => select({ machine: machine.id, thread: thread.id })}
          {...(ask ? { action: { label: 'Commit…', title: 'Ask to have its thread commit them', onClick: () => ask.ask(`Have ${ask.ref(machine.id, thread.id)} commit what's uncommitted on ${tree.branch}.`) } } : {})} />
      ))}
    </HomeSection>
  )
}
