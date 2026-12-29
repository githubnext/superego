// github, UI half: a thread's pull requests, drawn from its facts (so a phone or a browser sees what the desktop does,
// never asking GitHub itself). In the title bar, a chip: the leading pull request's glyph, number and road to merge,
// opening a menu (shown beside, its files changed, on GitHub, in a Browser pane, its URL copied, asked about now, detached; on a phone,
// rows of the thread's sheet). On its row in
// the sidebar, its glyph with a dot for its checks, spelled out on the row's card with the road; in thread details,
// every one with how it came. Its own pane (`pull-request`). A pull request's URL in a message drawn with its state,
// ⌘-click showing it beside. In ⌘K: attach one, show the thread's, go to any thread's. Settings: this machine's gh.
// What happened to it (checks failed, a review, merged), the daemon half's notices in the thread: drawn here, a glyph
// and a headline. Watch… (the chip's menu) wakes the thread's agent when its checks finish or it's reviewed. Ask to
// merge (the chip's menu, the pane) asks the agent to, in a message from the user naming it (`@pr:`). Its own pull
// request merged, with none of its others open and no others' work it coordinates, the thread's work is done
// (archivesWith): Archive this thread beside the chip, in its menu and the pane (not by itself). A worktree's branch pushed with no pull request: Open pull request (beside where the chip would be, the
// thread's menu) asks the agent to open one, as the repository's rules say. On Home, the
// pull requests failing their checks (Fix asks the Superego agent to have the thread fix them) and those ready to merge (Merge asks the
// thread's agent), from the threads' facts: each shows its thread, beside it.
import { useState } from 'react'
import {
  call, copyText, defineAction, has, defineUiExtension, Dialog, HomeRow, HomeSection, keyLabel, mentionRef, useHomeAsk, type EntryProps, factsOf, hasWebViews, HeaderChip, Menu, Picker, PromptDialog, score, ThreadBadge, ThreadMenuItem, useAllThreads,
  useDispatch, useMachines, useNarrow, useSelection, type ComposerWhere, type LinkProps, type MachineEntry, type MentionItem, type SettingsComponentProps, type SlotProps, type Store, type ThreadInfo, type UiApi,
  type WindowContext,
} from '@superegotools/app/ui'
import { ArchiveIcon, ArrowClockwiseIcon, ArrowSquareOutIcon, BellIcon, Button, CopyIcon, GitDiffIcon, GitMergeIcon, GitPullRequestIcon, GlobeIcon, LinkBreakIcon, SquareSplitHorizontalIcon, Switch, Tooltip } from '@superegotools/ui'
import { CheckGlyph, CommentGlyph, PrGlyph, PrMark, Road } from './glyphs.tsx'
import { ACTIVITY, ACTIVITY_NOTICE, PREVIEW, type Preview } from './activity.ts'
import { ActivityNotice, ActivityPane, ActivityRows, follows, sameRef, supported } from './activity-pane.tsx'
import { PullRequestPane } from './pane.tsx'
import { keepTabs, showTab, type Tab } from './tabs.ts'
import {
  about, ARCHIVE_LABEL, archivesWith, ATTACH, DETACH, homePrs, howWord, lead, mergeAsk, MENTION, mentionIdOf, NOTICE, OPEN_ASK, OPEN_PRS, PANE, parsePr, prOfMention, prProgress, problemText, REFRESH, road, SECTION, spell, UNWATCH, WATCH, watchWord, word,
  type GhStatus, type GithubFacts, type NoticeData, type OpenPrs, type PrFact, type PrSummary, type Watch,
} from './shared.ts'
import './styles.css'

/** A thread's pull requests, newest first. */
export const prsOf = (thread: ThreadInfo): PrFact[] => factsOf<GithubFacts>(thread, about)?.prs ?? []

/**
 * What's open now: the Attach prompt (for a thread, with the URL it starts with), the Watch dialog (for a thread's pull
 * request), the Go to picker, or what failed.
 */
type Asking = { attach?: { machine: string; thread: string; url: string }; watch?: { machine: string; thread: string; pr: PrFact }; going?: boolean; failed?: string }

let api: UiApi
let asking: Store<Asking>

/** The pull request's URL on the clipboard, if that's what's there; nothing when it can't be read. */
async function clipboardPr(): Promise<string> {
  try {
    const text = await navigator.clipboard?.readText()
    return text && parsePr(text) ? parsePr(text)!.url : ''
  } catch {
    // Not allowed to read it here (a browser asks first, or says no): the prompt starts empty instead.
    return ''
  }
}
const askAttach = async (machine: string, thread: string) => asking.set({ attach: { machine, thread, url: await clipboardPr() } })

/** Run an action, its failure in the console and, through the promise, to whoever shows it. */
const run = (id: string, params: Record<string, unknown>, machine: string) => api.dispatch(id, params, { machine })
/** Something done from a menu: what went wrong said in the console and in a dialog. */
const reported = (work: Promise<unknown>, what: string) => {
  work.catch((error: Error) => { console.error(`github: ${what} failed:`, error); asking.set({ failed: `${what} failed: ${error.message}` }) })
}

/**
 * Ask the thread's agent to merge a pull request: a message from the user, after what it's doing if it's busy. Nothing
 * merges here.
 */
export const askToMerge = (machine: string, thread: string, url: string) => {
  const ref = parsePr(url)
  if (ref) reported(run('thread.send', { thread, text: mergeAsk(ref), requestId: crypto.randomUUID(), whenBusy: 'followUp' }, machine), 'Asking to merge it')
}

/**
 * The pull request of a thread's (`key`'s, else any) whose merging finished its work (archivesWith), so Archive this
 * thread is offered beside it; nothing when none did.
 */
export function useArchiveOffer(machine: string, thread: ThreadInfo, key?: string): PrFact | undefined {
  const threads = useAllThreads()[machine] ?? []
  const prs = prsOf(thread)
  return prs.find((p) => (key === undefined || sameRef(p.key, key)) && archivesWith(thread, p, prs, threads))
}
/** Archive a thread, as its title bar's Archive does: its worktree and branch as archiving goes with them. */
export const archiveThread = (machine: string, thread: string) => reported(run('thread.archive', { thread }, machine), 'Archiving the thread')

/**
 * The thread's own branch, pushed with no pull request yet (`GithubFacts.pushed`), unless it has one attached (an
 * agent's `gh pr create` attaches it before the branch is looked at again).
 */
export const unopened = (thread: ThreadInfo) => {
  const facts = factsOf<GithubFacts>(thread, about)
  return !thread.archived && !facts?.prs.length ? facts?.pushed : undefined
}
/** Ask the thread's agent to open a pull request for its branch: a message from the user, after what it's doing. */
export const askToOpen = (machine: string, thread: string) =>
  reported(run('thread.send', { thread, text: OPEN_ASK, requestId: crypto.randomUUID(), whenBusy: 'followUp' }, machine), 'Asking for a pull request')

/** Show a pull request beside a thread. */
export const showPr = (machine: string, thread: string, url: string, tab?: Tab) => {
  if (tab) showTab(url, tab)
  reported(run('pane.open', { thread, kind: PANE, params: { url } }, machine), 'Showing the pull request')
}
const onGitHub = (url: string) => { window.open(url, '_blank', 'noopener,noreferrer') }

export const watchPr = (machine: string, thread: string, pr: PrFact) => asking.set({ watch: { machine, thread, pr } })

export const showActivity = (machine: string, thread: string, url?: string, job?: number) => {
  const pr = url && parsePr(url)
  if (pr) return showPr(machine, thread, pr.url, 'overview')
  reported(run('pane.open', { thread, kind: ACTIVITY, params: { url, job } }, machine), 'Browsing GitHub')
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    api = superego
    asking = superego.store<Asking>('asking', {})
    keepTabs(superego.store<Record<string, Tab>>('tabs', {}, { persist: true }))
    superego.pane(ACTIVITY, { title: () => 'GitHub', icon: GlobeIcon, component: ActivityPane })
    superego.entry(ACTIVITY_NOTICE, ActivityNotice)
    superego.pane(PANE, {
      title: (pane) => { const ref = parsePr(String((pane.params as { url?: string } | undefined)?.url ?? '')); return ref ? `#${ref.number}` : 'Pull request' },
      icon: GitPullRequestIcon, component: PullRequestPane,
    })
    const preview = ticketPreviews()
    superego.link({
      match: (href, kind) => kind === 'link' && !!ticketUrl(href)?.issue,
      render: IssueLink, preview,
      open(href, { beside, openUrl }) {
        if (beside && openUrl) openUrl(href)
        else onGitHub(href)
      },
      target: href => href.replace(/^https:\/\//i, '').replace(/\/$/, ''),
    })
    // `@pr:` offers the thread's pull requests, then its repository's open ones; sent, one's a `pr:` link to the pane.
    superego.composer.mention({ kind: MENTION, title: 'Pull requests', icon: GitPullRequestIcon, list: mentionable })
    superego.link({
      match: `${MENTION}:`,
      render: PrMentionLink, preview,
      open(href, { machine, thread }) {
        const ref = prOfMention(decodeURIComponent(href.slice(MENTION.length + 1)))
        if (!ref) return 'Not a pull request'
        if (!machine || !thread || thread.without?.includes(about.name)) { onGitHub(ref.url); return undefined }
        return run('pane.open', { thread: thread.id, kind: PANE, params: { url: ref.url } }, machine).then(() => undefined, (error: Error) => error.message)
      },
      target: (href) => { const ref = prOfMention(decodeURIComponent(href.slice(MENTION.length + 1))); return ref ? `${ref.owner}/${ref.repo}#${ref.number}` : href },
    })
    // On the mat beside a thread with no pane open, its pull request leads (before a dev server and the changes).
    superego.paneSuggestion(({ thread }) => {
      const pr = lead(prsOf(thread))
      return pr && { kind: PANE, params: { url: pr.url }, title: `#${pr.number}`, detail: word(pr), icon: GitPullRequestIcon }
    }, { order: 10 })
    superego.slot('header.chips', PrChip)
    superego.slot('thread.badge', PrRowMark)
    superego.slot('thread.menu', PrMenuItems)
    superego.slot('details.section', PrDetails)
    superego.slot('home.section', HomePrs, { order: 20 })
    superego.slot('overlay', Asks)
    superego.settings(SECTION, GhSection)
    superego.entry(NOTICE, PrNotice)
    superego.link({
      match: (href, kind) => kind === 'link' && Boolean(parsePr(href)),
      render: PrLink, preview,
      open(href, { beside, machine, thread }) {
        const ref = parsePr(href)!
        if (beside && machine && thread && !thread.without?.includes(about.name)) return run('pane.open', { thread: thread.id, kind: PANE, params: { url: ref.url } }, machine).then(() => undefined, (error: Error) => error.message)
        onGitHub(href)
        return undefined
      },
      target: (href) => { const ref = parsePr(href)!; return `${ref.owner}/${ref.repo}#${ref.number}` },
    })
    const shown = (c: WindowContext) => c.selection && c.threadOf(c.selection)
    superego.action(defineAction({
      id: 'github.browser', title: 'Browse GitHub',
      when: c => !!shown(c) && !shown(c)!.without?.includes(about.name) && c.machines.some(m => m.id === c.selection?.machine && supported(m)),
      run: (_, c) => { if (c.selection) showActivity(c.selection.machine, c.selection.thread) },
    }))
    superego.action(defineAction({
      id: 'github.attach-prompt', title: 'Attach pull request…',
      when: (c) => Boolean(shown(c) && !shown(c)!.without?.includes(about.name)),
      run: async (_p, c) => { if (c.selection) await askAttach(c.selection.machine, c.selection.thread) },
    }))
    superego.action(defineAction({
      id: 'github.show', title: 'Show pull request',
      when: (c) => Boolean(shown(c) && prsOf(shown(c)!).length),
      run: (_p, c) => { const t = c.selection && c.threadOf(c.selection); const pr = t && lead(prsOf(t)); if (pr) showPr(c.selection!.machine, t.id, pr.url) },
    }))
    superego.action(defineAction({ id: 'github.go', title: 'Go to pull request…', run: () => asking.set({ going: true }) }))
  },
})

// ── Title bar ────────────────────────────────────────────────────────────────────────────────────────────────────
/** What a pull request's tooltip says: spelled out, and what's wrong. */
const tooltip = (pr: PrSummary, machine: MachineEntry) =>
  [pr.title ? `${pr.repo}#${pr.number}: ${pr.title}` : `${pr.repo}#${pr.number}`, spell(pr), pr.error && problemText(pr.error, machine.id === 'local' ? 'this machine' : machine.label)].filter(Boolean).join('\n')

/** The leading pull request: its glyph, number and road, `+N` for others; pressed, a menu of what to do with it. */
function PrChip({ machine, thread }: SlotProps['header.chips']) {
  const narrow = useNarrow()
  const prs = prsOf(thread)
  const first = lead(prs)
  const done = useArchiveOffer(machine.id, thread)
  const delivery = supported(machine) && follows(thread).some(f => sameRef(f.url, first?.url) && f.events.length)
  // On a phone, the chip's own rows of the sheet have them, and the thread's menu.
  const branch = unopened(thread)
  if (!first) {
    return branch && !narrow ? (
      <Tooltip kind="detail" side="bottom" content={`Ask the agent to open one for ${branch}`}>
        <button type="button" className="github-offer" onClick={() => askToOpen(machine.id, thread.id)}><GitPullRequestIcon size={13} aria-hidden />Open pull request</button>
      </Tooltip>
    ) : null
  }
  const others = prs.filter((p) => p !== first)
  // On a phone, the chip's menu is rows of the thread's sheet under it: no head, no separators.
  const menu = <>
    {!narrow && <><PrMenuHead pr={first} machine={machine} /><Menu.Separator /></>}
    {done && <ThreadMenuItem icon={ArchiveIcon} keys="thread.archive" onClick={() => archiveThread(machine.id, thread.id)}>{ARCHIVE_LABEL}</ThreadMenuItem>}
    {done && !narrow && <Menu.Separator />}
    <PrActions machine={machine} thread={thread} pr={first} separated={!narrow} />
    {others.map((pr) => (
      <ThreadMenuItem key={pr.key} icon={GitPullRequestIcon} onClick={() => showPr(machine.id, thread.id, pr.url)}>Show #{pr.number}: {word(pr)}</ThreadMenuItem>
    ))}
  </>
  return (<>
    <HeaderChip title={tooltip(first, machine)} label="Pull request" icon={GitPullRequestIcon} menu={menu}>
      <span className={`github-chip${first.state === 'closed' ? ' is-closed' : ''}`} aria-label={`Pull request: ${spell(first)}`}>
        <PrGlyph state={first.state} size={13} />
        <span className="github-chip__n">#{first.number}</span>
        <Road pr={first} />
        {others.length > 0 && <span className="github-chip__more">+{others.length}</span>}
        {(first.watch || delivery) && <BellIcon className="github-chip__watch" size={12} aria-label={`Watching ${[first.watch && watchWord(first.watch), delivery && 'delivery'].filter(Boolean).join(' and ')}`} />}
      </span>
    </HeaderChip>
    {done && !narrow && (
      <Tooltip kind="detail" side="bottom" content={`#${done.number} is merged: archive this thread`}>
        <button type="button" className="github-offer" onClick={() => archiveThread(machine.id, thread.id)}><ArchiveIcon size={13} aria-hidden />Archive</button>
      </Tooltip>
    )}
  </>)
}

/** The menu's head: its title, then checks, review and merge, each how it stands. */
function PrMenuHead({ pr, machine }: { pr: PrSummary; machine: MachineEntry }) {
  const [checks, review, merge] = road(pr)
  const stage = (label: string, segment: string | undefined, said: string) => (
    <div className="github-menu__stage"><i className={`github-menu__dot is-${segment ?? 'todo'}`} /><span>{label}</span><span className="github-menu__said">{said}</span></div>
  )
  return (
    <div className="github-menu__head">
      <div className="github-menu__title">{pr.title || `${pr.repo}#${pr.number}`}</div>
      {pr.error && <div className="github-menu__problem">{problemText(pr.error, machine.id === 'local' ? 'this machine' : machine.label)}</div>}
      {pr.state === 'open' || pr.state === 'draft' ? <>
        {stage('Checks', checks, pr.checks === 'failing' ? `${pr.failing} failing` : pr.checks === 'none' ? 'none' : pr.checks)}
        {stage('Review', review, pr.review === 'changes' ? 'changes requested' : pr.review === 'approved' ? 'approved' : pr.review === 'required' ? 'required' : 'not required')}
        {stage('Merge', merge, pr.state === 'draft' ? 'draft' : pr.mergeable === 'conflicting' ? 'conflicts' : merge === 'ready' ? 'ready' : 'not yet')}
      </> : pr.state && <div className="github-menu__said">{word(pr)}</div>}
    </div>
  )
}

/** What to do with a pull request: the chip's menu (on a phone, rows of the thread's sheet). */
function PrActions({ machine, thread, pr, separated }: { machine: MachineEntry; thread: ThreadInfo; pr: PrFact; separated: boolean }) {
  return <>
    <ThreadMenuItem icon={GitPullRequestIcon} keys="github.show" onClick={() => showPr(machine.id, thread.id, pr.url, 'overview')}>Show pull request</ThreadMenuItem>
    <ThreadMenuItem icon={GitDiffIcon} onClick={() => showPr(machine.id, thread.id, pr.url, 'files')}>Show files changed</ThreadMenuItem>
    <ThreadMenuItem icon={ArrowSquareOutIcon} onClick={() => onGitHub(pr.url)}>Open on GitHub</ThreadMenuItem>
    {hasWebViews() && (
      <ThreadMenuItem icon={GlobeIcon} onClick={() => reported(run('pane.open', { thread: thread.id, kind: 'browser', params: { url: pr.url } }, machine.id), 'Opening it in a Browser pane')}>Open in Browser pane</ThreadMenuItem>
    )}
    <ThreadMenuItem icon={CopyIcon} onClick={() => reported(copyText(pr.url), 'Copying its URL')}>Copy URL</ThreadMenuItem>
    {pr.state === 'open' && <ThreadMenuItem icon={GitMergeIcon} onClick={() => askToMerge(machine.id, thread.id, pr.url)}>Ask to merge</ThreadMenuItem>}
    {separated && <Menu.Separator />}
    <ThreadMenuItem icon={ArrowClockwiseIcon} onClick={() => reported(run(REFRESH, { pr: pr.url }, machine.id), 'Refreshing it')}>Refresh</ThreadMenuItem>
    {(pr.state === 'open' || pr.state === 'draft' || pr.watch) && (
      <ThreadMenuItem icon={BellIcon} onClick={() => watchPr(machine.id, thread.id, pr)}>{pr.watch ? `Watching ${watchWord(pr.watch)}…` : 'Watch…'}</ThreadMenuItem>
    )}
    {separated && <Menu.Separator />}
    <ThreadMenuItem icon={LinkBreakIcon} danger onClick={() => reported(run(DETACH, { thread: thread.id, pr: pr.key }, machine.id), 'Detaching it')}>Detach</ThreadMenuItem>
  </>
}

// ── Sidebar ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** On its row: the leading pull request's glyph and checks; nothing for a closed one. Spelled out on its card, with the road. */
function PrRowMark({ machine, thread }: SlotProps['thread.badge']) {
  const pr = lead(prsOf(thread))
  if (!pr || pr.state === 'closed') return null
  const label = spell(pr)
  return (
    <ThreadBadge label={label} title={tooltip(pr, machine)} spelled={
      <span className="github-spelled"><PrMark pr={pr} size={12} /><span>#{pr.number}</span><Road pr={pr} /><span className="github-spelled__word">{word(pr).toLowerCase()}</span></span>
    }>
      <PrMark pr={pr} size={12} />
    </ThreadBadge>
  )
}

/** In its row's menu (and a phone's sheet): show it, open it on GitHub, detach it; attach one. */
function PrMenuItems({ machine, thread }: SlotProps['thread.menu']) {
  const pr = lead(prsOf(thread))
  if (thread.without?.includes(about.name)) return null
  return <>
    {supported(machine) && <ThreadMenuItem icon={GlobeIcon} keys="github.browser" onClick={() => showActivity(machine.id, thread.id)}>Browse GitHub</ThreadMenuItem>}
    {pr && <ThreadMenuItem icon={GitPullRequestIcon} keys="github.show" onClick={() => showPr(machine.id, thread.id, pr.url)}>Show pull request #{pr.number}</ThreadMenuItem>}
    {pr && <ThreadMenuItem icon={ArrowSquareOutIcon} onClick={() => onGitHub(pr.url)}>Open #{pr.number} on GitHub</ThreadMenuItem>}
    {pr && <ThreadMenuItem icon={LinkBreakIcon} danger onClick={() => reported(run(DETACH, { thread: thread.id, pr: pr.key }, machine.id), 'Detaching it')}>Detach #{pr.number}</ThreadMenuItem>}
    {unopened(thread) && <ThreadMenuItem icon={GitPullRequestIcon} onClick={() => askToOpen(machine.id, thread.id)}>Open pull request</ThreadMenuItem>}
    <ThreadMenuItem icon={GitPullRequestIcon} keys="github.attach-prompt" onClick={() => void askAttach(machine.id, thread.id)}>Attach pull request…</ThreadMenuItem>
  </>
}

// ── Thread details ───────────────────────────────────────────────────────────────────────────────────────────────
/** Every pull request of the thread, with how it came. */
function PrDetails({ machine, thread }: SlotProps['details.section']) {
  const prs = prsOf(thread)
  const activity = supported(machine) ? follows(thread) : []
  const other = activity.filter(f => f.item.kind !== 'pr')
  if (!prs.length && !other.length) return null
  return (
    <>
      {!!prs.length && <h5>Pull requests</h5>}
      <ul className="github-details">
        {prs.map((pr) => (
          <li key={pr.key} title={tooltip(pr, machine)}>
            <button type="button" className="github-details__pr" onClick={() => showPr(machine.id, thread.id, pr.url)}>
              <PrMark pr={pr} size={13} />
              <span className="github-details__title">{pr.repo}#{pr.number}{pr.title ? ` ${pr.title}` : ''}</span>
            </button>
            <span className="github-details__said">{word(pr)} · {howWord[pr.how]}</span>
            {activity.filter(f => sameRef(f.url, pr.url)).map(f => <span className="github-details__said" key={f.url}>{f.error || (f.wake ? 'Watching delivery · wakes agent' : 'Watching delivery')}</span>)}
          </li>
        ))}
      </ul>
      {!!other.length && <><h5>GitHub</h5>{other.map(f => <div className="gha" key={f.url}>
        <ActivityRows items={[f.item]} open={() => showActivity(machine.id, thread.id, f.url)} />
        {f.events.length > 0 && <small><BellIcon size={12} /> {f.wake ? 'Watching · wakes agent' : 'Watching'}</small>}
        {f.error && <div className="github-watch__problem">{f.error}</div>}
      </div>)}</>}
    </>
  )
}

// ── Links in messages ────────────────────────────────────────────────────────────────────────────────────────────
/** Every thread's pull requests, on every machine the window reaches: which have this one, and how it stands. */
function whereIs(all: UiApi['window']['threads'], key: string | undefined) {
  const found: { machine: string; thread: ThreadInfo; pr: PrFact }[] = []
  if (!key) return found
  for (const [machine, threads] of Object.entries(all)) {
    for (const thread of threads ?? []) {
      const pr = prsOf(thread).find((p) => sameRef(p.key, key))
      if (pr) found.push({ machine, thread, pr })
    }
  }
  return found
}

// Unlike PR navigation (also Enterprise), don't claim arbitrary sites' /issues paths.
function ticketUrl(href: string) {
  const match = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/(pull|issues)\/([1-9]\d*)(?=[/?#]|$)/i.exec(href)
  if (!match || /^\.{1,2}$/.test(match[2]!) || !Number.isSafeInteger(Number(match[4]))) return
  const [, owner, repo, kind, number] = match
  return { url: `https://github.com/${owner}/${repo}/${kind!.toLowerCase()}/${number}`, label: `${owner}/${repo}#${number}`, issue: kind!.toLowerCase() === 'issues' }
}

// Markdown keeps its link place stable as facts change. Read the window when the card opens.
function currentThread({ machine, thread }: LinkProps['where']) {
  if (!machine || !thread || thread.copy) return thread
  const window = api.window
  if (window.selection?.machine === machine && window.thread?.id === thread.id) return window.thread
  return window.threads[machine]?.find(t => t.id === thread.id) ?? thread
}

function ticketPreviews() {
  // Share in-flight reads and recent results across mentions, fragments and /files links on this machine.
  const recent = new Map<string, { until: number; read: Promise<Preview> }>()
  function read(machine: string, url: string) {
    const key = JSON.stringify([machine, url.toLowerCase()])
    const cached = recent.get(key)
    if (cached && cached.until > Date.now()) return cached.read
    const entry = { until: Infinity, read: call<Preview>(machine, PREVIEW, { url }) }
    recent.set(key, entry)
    if (recent.size > 64) recent.delete(recent.keys().next().value!)
    entry.read.then(() => { entry.until = Date.now() + 60_000 }, () => {
      if (recent.get(key) === entry) recent.delete(key)
    })
    return entry.read
  }
  return async (href: string, where: LinkProps['where']) => {
    const mention = href.startsWith(`${MENTION}:`)
    const url = mention ? prOfMention(decodeURIComponent(href.slice(MENTION.length + 1)))?.url : href
    const ticket = url && ticketUrl(url)
    if (!ticket) return null

    const { machine } = where
    const thread = currentThread(where)
    if (thread?.without?.includes(about.name)) return null
    const facts = thread && factsOf<GithubFacts>(thread, about)
    const issue = ticket.issue ? facts?.activity?.find(a => sameRef(a.url, ticket.url))?.item : undefined
    if (issue?.kind === 'issue') return <TicketCard label={ticket.label} title={issue.title} state={issue.state} summary={issue.subtitle ?? ''} />
    const matches = ticket.issue ? [] : whereIs(api.window.threads, parsePr(ticket.url)?.key)
    const known = !ticket.issue ? facts?.prs.find(p => sameRef(p.url, ticket.url)) : undefined
    const pr = known?.title && known.state ? known : matches.find(w => w.pr.title && w.pr.state)?.pr
    const details = !ticket.issue && !mention ? <>
      {matches.length > 0 && <div>{related(matches)}</div>}
      <div>{shortcut()}</div>
    </> : null
    if (pr?.title && pr.state) return <TicketCard label={ticket.label} title={pr.title} state={pr.state} summary={prProgress(pr)}>{details}</TicketCard>
    if (!machine || thread?.copy || !has(api.window.machines.find(m => m.id === machine), 'ext:github@^1.7')) {
      return details && <div className="github-preview">{details}</div>
    }
    return <TicketCard label={ticket.label} {...await read(machine, ticket.url)}>{details}</TicketCard>
  }
}

const related = (matches: ReturnType<typeof whereIs>) => `On ${matches.map(w => `“${w.thread.title}”`).join(', ')}`
const shortcut = () => `${keyLabel('mod+click')} to open in pane`

function TicketCard({ label, title, state, summary, children }: Preview & { label: string; children?: React.ReactNode }) {
  return <div className="github-preview">
    <div>{label} · {state}</div>
    <strong>{title}</strong>
    {summary && <div>{summary}</div>}
    {children}
  </div>
}

// Keep the web link's pane button a separate control, outside the hover trigger.
function IssueLink({ href, children, title, where, attributes, open, withPreview }: LinkProps) {
  const link = <a {...attributes} href={href} title={title} target="_blank" rel="noreferrer"
    onClick={e => { if (where.openUrl && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void open(true) } }}>{children}</a>
  return <>{withPreview ? withPreview(link) : link}
    {where.openUrl && <button type="button" className="md__pane-link" aria-label="Open in a pane" title="Open in a pane" onClick={() => where.openUrl!(href)}>
      <SquareSplitHorizontalIcon aria-hidden />
    </button>}
  </>
}

/** Keep the native tooltip on Enterprise and other links with no preview. */
function PrLink({ href, children, title, attributes, open, withPreview }: LinkProps) {
  const ref = parsePr(href)
  const where = whereIs(useAllThreads(), ref?.key)
  const pr = where[0]?.pr
  const said = [title, pr && spell(pr), where.length ? related(where) : undefined, shortcut()].filter(Boolean).join('\n')
  const link = (
    <a {...attributes} href={href} title={said} target="_blank" rel="noreferrer" className={['github-link', attributes?.className].filter(Boolean).join(' ')}
      onClick={(e) => { if (e.metaKey || e.ctrlKey) { e.preventDefault(); void open(true) } }}>
      {pr && <PrGlyph state={pr.state} size={12} />}{children}
    </a>
  )
  return withPreview && ticketUrl(href) ? withPreview(link) : link
}

// ── `@pr:` mentions ──────────────────────────────────────────────────────────────────────────────────────────────
/** Ahead of every open pull request: the thread's own. */
const ATTACHED = 1e15

/**
 * What `@pr:` offers where the composer is: the thread's pull requests (newest first), then the open ones of the
 * repository its folder is in (gh's, through the machine, newest first). Those failing to come, the thread's alone.
 */
async function mentionable({ machine, cwd, thread }: ComposerWhere): Promise<MentionItem[]> {
  const items = new Map<string, MentionItem>()
  for (const pr of thread ? prsOf(thread) : []) {
    const ref = parsePr(pr.url)
    if (ref) items.set(ref.key, { id: mentionIdOf(ref), label: `#${pr.number}${pr.title ? ` ${pr.title}` : ''}`, detail: `${pr.repo} · this thread's`, order: ATTACHED + pr.at })
  }
  const folder = thread?.cwd ?? cwd.trim()
  if (folder && has(machine, `ext:${about.name}`)) {
    try {
      const { prs } = await call<OpenPrs>(machine.id, OPEN_PRS, { cwd: folder })
      for (const pr of prs) {
        const ref = parsePr(pr.url)
        if (ref && !items.has(ref.key)) items.set(ref.key, { id: mentionIdOf(ref), label: `#${pr.number} ${pr.title}`, detail: `${ref.owner}/${ref.repo}${pr.draft ? ' · draft' : ''}`, order: pr.number })
      }
    } catch (error) {
      console.error(`github: listing the open pull requests of ${folder} to mention one failed:`, error)
    }
  }
  return [...items.values()]
}

/** A sent `@pr:` mention: a link to the pull request's pane, with its state where a thread here has it. */
function PrMentionLink({ href, children, attributes, open, withPreview }: LinkProps) {
  const ref = prOfMention(decodeURIComponent(href.slice(MENTION.length + 1)))
  const where = whereIs(useAllThreads(), ref?.key)
  const pr = where[0]?.pr
  const link = (
    <a {...attributes} href={ref?.url ?? href} title={[ref && `${ref.owner}/${ref.repo}#${ref.number}`, pr && spell(pr)].filter(Boolean).join('\n')}
      className={['github-link', attributes?.className].filter(Boolean).join(' ')}
      onClick={(e) => { e.preventDefault(); void open(false).then((failed) => { if (failed) console.error(`github: opening ${href} failed: ${failed}`) }) }}>
      {pr && <PrGlyph state={pr.state} size={12} />}{children}
    </a>
  )
  return withPreview && ref && ticketUrl(ref.url) ? withPreview(link) : link
}

// ── Asking ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The Attach prompt and the Go to picker, while one is open. */
function Asks() {
  const now = asking.use()
  const close = () => asking.set({})
  if (now.attach) return <AttachPrompt {...now.attach} onClose={close} />
  if (now.watch) return <WatchDialog {...now.watch} onClose={close} />
  if (now.going) return <GoTo onClose={close} />
  if (now.failed) return <Dialog title="GitHub" onClose={close} footer={<Button variant="primary" onClick={close}>OK</Button>}>{now.failed}</Dialog>
  return null
}

function AttachPrompt({ machine, thread, url, onClose }: { machine: string; thread: string; url: string; onClose(): void }) {
  return (
    <PromptDialog title="Attach pull request" description="Its URL: its state then shows on this thread, and it's followed." placeholder="https://github.com/owner/repo/pull/123"
      defaultValue={url} confirmLabel="Attach" onClose={onClose}
      validate={(text) => parsePr(text) ? undefined : "That isn't a pull request's URL."}
      onSubmit={async (text) => { await run(ATTACH, { thread, url: text }, machine) }} />
  )
}

/**
 * Watch…: wake the thread's agent when the pull request's checks finish, when it's reviewed, or both; or stop. Saved
 * on the thread's machine; what fails said in the dialog.
 */
function WatchDialog({ machine, thread, pr, onClose }: { machine: string; thread: string; pr: PrFact; onClose(): void }) {
  const was: Watch = pr.watch ?? {}
  const [checks, setChecks] = useState(was.checks !== false)
  const [reviews, setReviews] = useState(pr.watch ? was.reviews !== false && was.until !== 'checks' : true)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string>()
  const act = (work: Promise<unknown>, what: string) => {
    setBusy(true)
    setFailed(undefined)
    work.then(onClose, (error: Error) => { console.error(`github: ${what} failed:`, error); setFailed(`${what} failed: ${error.message}`); setBusy(false) })
  }
  const save = () => act(run(WATCH, { thread, pr: pr.key, ...(checks ? {} : { checks: false }), ...(reviews ? {} : { reviews: false }) }, machine), 'Watching it')
  const stop = () => act(run(UNWATCH, { thread, pr: pr.key }, machine), 'Stopping')
  return (
    <Dialog title={`Watch #${pr.number}`} size="small" onClose={onClose} footer={<>
      {pr.watch && <Button variant="danger" disabled={busy} onClick={stop}>Stop watching</Button>}
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={busy || (!checks && !reviews)} onClick={save}>{pr.watch ? 'Save' : 'Watch'}</Button>
    </>}>
      <div className="github-watch">
        <p className="github-watch__say">Wake the agent, until it's merged or closed:</p>
        <div className="github-watch__row"><span>When its checks finish</span><Switch label="When its checks finish" checked={checks} onChange={setChecks} /></div>
        <div className="github-watch__row"><span>When it's reviewed</span><Switch label="When it's reviewed" checked={reviews} onChange={setReviews} /></div>
        {failed && <p className="github-watch__problem" role="alert">{failed}</p>}
      </div>
    </Dialog>
  )
}

// ── Notices ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** What happened to a pull request, as the daemon half told the thread: a glyph, a headline, a line of detail. */
function PrNotice({ entry }: EntryProps) {
  const data = entry.data as NoticeData
  const glyph = data.event === 'checks-failed' ? <CheckGlyph result="fail" size={14} />
    : data.event === 'checks-passed' ? <CheckGlyph result="pass" size={14} />
    : data.event === 'changes' ? <CommentGlyph size={14} tone="changes" />
    : data.event === 'approved' ? <CheckGlyph result="pass" size={14} />
    : data.event === 'comments' ? <CommentGlyph size={14} tone="quiet" />
    : <PrGlyph state={data.event === 'merged' ? 'merged' : 'closed'} size={14} />
  return (
    <div className={`github-notice is-${data.event}`}>
      <div className="github-notice__head">{glyph}<span>{data.headline}</span></div>
      {data.detail && <div className="github-notice__detail">{data.detail}</div>}
      {data.watched && <div className="github-notice__detail">Watching #{data.number}.</div>}
    </div>
  )
}

/** Every pull request the window's threads have, newest first: picked, its thread shown, the pull request beside. */
function GoTo({ onClose }: { onClose(): void }) {
  const all = useAllThreads()
  const machines = useMachines()
  const { select } = useSelection()
  const items = Object.entries(all).flatMap(([machine, threads]) => (threads ?? []).flatMap((thread) => prsOf(thread).map((pr) => ({ machine, thread, pr }))))
    .sort((a, b) => b.pr.at - a.pr.at)
  return (
    <Picker label="Go to pull request" placeholder="Pull requests, by number, title or repository" items={items} onClose={onClose}
      empty={items.length ? 'Nothing matches' : 'No thread has a pull request'}
      filter={(list, query) => query ? list.map((i) => ({ i, s: score(query, `#${i.pr.number} ${i.pr.title ?? ''} ${i.pr.repo} ${i.thread.title}`) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.i) : list}
      row={({ machine, thread, pr }) => ({
        key: `${machine}/${thread.id}/${pr.key}`, glyph: <PrMark pr={pr} size={13} />, title: `#${pr.number} ${pr.title ?? ''}`,
        detail: `${pr.repo} · ${thread.title}${machines.length > 1 ? ` · ${machines.find((m) => m.id === machine)?.label ?? machine}` : ''}`,
      })}
      onPick={({ machine, thread, pr }) => { onClose(); select({ machine, thread: thread.id }); showPr(machine, thread.id, pr.url) }} />
  )
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** This machine's gh: signed in as whom, or what's missing and how to fix it; asked again on a click. */
function GhSection({ target, section }: SettingsComponentProps) {
  const status = section.data as GhStatus | null | undefined
  const dispatch = useDispatch()
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState<string>()
  const check = () => {
    setChecking(true)
    setFailed(undefined)
    dispatch(REFRESH, {}, { machine: target }).catch((error: Error) => { console.error('github: checking gh failed:', error); setFailed(error.message) }).finally(() => setChecking(false))
  }
  return (
    <div className="github-settings settings-card">
      <div className="setting">
        <div className="setting__label superego-selectable">
          {!status ? <p className="github-settings__line">Looking for gh…</p>
            : !status.installed ? <p className="github-settings__line is-problem">gh isn't installed here: install it (<a href="https://cli.github.com" target="_blank" rel="noreferrer">cli.github.com</a>), then run <code>gh auth login</code>.</p>
            : status.hosts.length === 0 ? <p className="github-settings__line is-problem">gh {status.version} isn't signed in: run <code>gh auth login</code>.</p>
            : status.hosts.map((h) => (
              <p key={h.host} className={`github-settings__line${h.ok ? '' : ' is-problem'}`}>
                {h.ok ? <>Signed in as <b>{h.login}</b> on {h.host}</> : <>Not signed in on {h.host}{h.error ? `: ${h.error}` : ''}: run <code>gh auth login --hostname {h.host}</code></>}
                {status.version && h === status.hosts[0] && <span className="github-settings__version"> · gh {status.version}</span>}
              </p>
            ))}
          {status?.troubles?.map((t) => <p key={t} className="github-settings__line is-problem">{t}</p>)}
          {failed && <p className="github-settings__line is-problem">{failed}</p>}
        </div>
        <div className="setting__control"><Button onClick={check} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</Button></div>
      </div>
    </div>
  )
}

// ── Home ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** On Home: pull requests failing their checks, then those ready to merge; each shows its thread, with it beside. */
function HomePrs({ machines }: SlotProps['home.section']) {
  const all = useAllThreads()
  const { select } = useSelection()
  const ask = useHomeAsk()
  const { failing, ready } = homePrs(machines, (m) => (all[m.id] ?? []).map((thread) => ({ id: thread.id, activeAt: thread.activeAt, title: thread.title, prs: prsOf(thread) })))
  const go = (machine: MachineEntry, thread: string, url: string) => { select({ machine: machine.id, thread }); showPr(machine.id, thread, url) }
  const fix = (machine: MachineEntry, thread: string, url: string) => {
    const ref = parsePr(url)
    return ask && ref ? { label: 'Fix', title: 'Ask to have its thread fix the checks', onClick: () => ask.ask(`Have ${ask.ref(machine.id, thread)} fix the failing checks on ${mentionRef(MENTION, mentionIdOf(ref))}.`) } : undefined
  }
  const merge = (machine: MachineEntry, thread: string, url: string) => ({ label: 'Merge', title: "Ask the thread's agent to merge it", onClick: () => askToMerge(machine.id, thread, url) })
  const rows = (list: typeof failing, action: typeof fix) => list.map(({ machine, thread, pr }) => {
    const button = action(machine, thread.id, pr.url)
    return (
      <HomeRow key={pr.key} glyph={<PrMark pr={pr} />} title={pr.title ?? `${pr.repo}#${pr.number}`} detail={thread.title} meta={<>{word(pr)} <Road pr={pr} small /></>}
        tooltip={tooltip(pr, machine)} onClick={() => go(machine, thread.id, pr.url)} {...(button ? { action: button } : {})} />
    )
  })
  return (
    <>
      {failing.length > 0 && <HomeSection title="Failing checks" chip={failing.length === 1 ? `#${failing[0]!.pr.number} failing` : 'failing'} icon={<CheckGlyph result="fail" size={12} />} count={failing.length}>{rows(failing, fix)}</HomeSection>}
      {ready.length > 0 && <HomeSection title="Ready to merge" chip={ready.length === 1 ? `#${ready[0]!.pr.number} ready` : 'ready to merge'} icon={<GitMergeIcon size={12} />} count={ready.length}>{rows(ready, merge)}</HomeSection>}
    </>
  )
}
