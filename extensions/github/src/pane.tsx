// github, UI half: the `pull-request` pane, one pull request beside a thread. Its title, its state, author and branches;
// a line of how it stands on its road to merge (tinted while something fails or changes are asked for); its
// description, folded while long. Then a row each, label left: conflicts; checks (how many fail, run and passed, what
// failed and what runs, what passed folded away); reviews (changes asked for, unresolved review comments, the rest);
// the threads that have it, on any machine. Then its conversation, as GitHub's Conversation tab has it (comments and
// reviews with words, oldest first). Its tab carries the road to merge. Overview, or Files: its files changed with
// their diffs (files.tsx). Drawn from the daemon's snapshot (`github.pr`, with the conversation), read again as the
// thread's summary of it changes.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  factsOf, has, Markdown, PaneAction, PaneHeader, PaneMessage, PaneNote, PaneTabs, useAllThreads, useDispatch, useMachines, useMethod, usePaneMention, usePaneScroll, useSelection, useTabNote,
  type PaneProps, type ThreadInfo,
} from '@superegotools/app/ui'
import { ArchiveIcon, ArrowClockwiseIcon, ArrowSquareOutIcon, GitMergeIcon, type SegmentedOption } from '@superegotools/ui'
import { Delivery, sameRef, supported } from './activity-pane.tsx'
import { FilesTab } from './files.tsx'
import { CheckGlyph, CommentGlyph, PrGlyph, Road } from './glyphs.tsx'
import { showTab, useTab, type Tab } from './tabs.ts'
import { archiveThread, askToMerge, showActivity, useArchiveOffer } from './ui.tsx'
import { about, ARCHIVE_LABEL, MENTION, mentionIdOf, parsePr, problemText, REFRESH, PR, type Check, type Conversation, type GithubFacts, type PrDetail, type PrView, type Remark, type ReviewBy } from './shared.ts'

/** A check's time: "4m 41s", "38s". */
const took = (check: Check) => {
  if (check.startedAt === undefined || check.completedAt === undefined) return undefined
  const s = Math.max(0, Math.round((check.completedAt - check.startedAt) / 1000))
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`
}
/** How long ago: "30s ago", "4m ago", "2h ago", "3d ago". */
const ago = (at: number, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - at) / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What it comes to, in a sentence, with its words coloured: "2 checks failing and alice requested changes." */
function Summary({ pr }: { pr: PrDetail }) {
  if (pr.state === 'merged') return <><b className="github-word is-merged">Merged</b>.</>
  if (pr.state === 'closed') return <><b className="github-word is-closed">Closed</b> without merging.</>
  const asked = pr.reviews.filter((r) => r.verdict === 'changes').map((r) => r.who)
  const bits = [
    pr.checks === 'failing' && <b key="c" className="github-word is-fail">{plural(pr.failing, 'check')} failing</b>,
    asked.length > 0 && <b key="r" className="github-word is-changes">{asked.join(', ')} requested changes</b>,
    pr.mergeable === 'conflicting' && <b key="m" className="github-word is-fail">it conflicts with {pr.base ?? 'its base'}</b>,
  ].filter(Boolean)
  if (bits.length) return <>{bits.flatMap((b, i) => i === 0 ? [b] : [i === bits.length - 1 ? ' and ' : ', ', b])}.</>
  if (pr.state === 'draft') return <>A <b className="github-word is-draft">draft</b>{pr.checks === 'pending' ? ': checks running' : ''}.</>
  if (pr.checks === 'pending') return <><b className="github-word is-pending">Checks running</b>{pr.review === 'approved' ? ', approved' : ''}.</>
  if (pr.review === 'approved') return <><b className="github-word is-pass">Approved</b>{pr.checks === 'passing' ? ', checks passing: ready to merge' : ''}.</>
  return <>{pr.checks === 'passing' ? 'Checks passing; ' : ''}waiting for review.</>
}

/** The pane's tabs: how it stands, and its files changed. */
const TABS: SegmentedOption<Tab>[] = [{ value: 'overview', label: 'Overview' }, { value: 'files', label: 'Files' }]

/** A reviewer's verdict, in words. */
const verdictWord: Record<ReviewBy['verdict'], string> = { approved: 'Approved', changes: 'Changes requested', commented: 'Commented', dismissed: 'Dismissed', pending: 'Pending' }

export function PullRequestPane({ machine, thread, pane }: PaneProps) {
  const url = String((pane.params as { url?: string } | undefined)?.url ?? '')
  const ref = parsePr(url)
  // Read again whenever the thread's summary of it changes (the poller found something new).
  const summary = factsOf<GithubFacts>(thread, about)?.prs.find((p) => sameRef(p.key, ref?.key))
  const { data, error, refetch } = useMethod<PrView>(machine.id, PR, { url, conversation: true }, { enabled: Boolean(ref), refresh: JSON.stringify(summary ?? null) })
  const dispatch = useDispatch()
  const [refreshing, setRefreshing] = useState<string | false>(false)
  const [revision, setRevision] = useState(0)
  const tab = useTab(ref?.url ?? url)
  const pr = data?.pr
  const offer = useArchiveOffer(machine.id, thread, ref?.key ?? '')
  const overviewScroll = usePaneScroll<HTMLDivElement>({ sub: 'overview' })
  usePaneMention(ref ? { kind: MENTION, id: mentionIdOf(ref), title: `${ref.owner}/${ref.repo}#${ref.number}` } : undefined)
  useTabNote(pr ? <Road pr={pr} small /> : null, pr ? `${pr.state}/${pr.checks}/${pr.review}/${pr.mergeable}` : '')
  if (!ref) return <PaneMessage>Not a pull request's URL: {url || '(none)'}</PaneMessage>
  if (error) return <PaneMessage>{error.message}</PaneMessage>
  if (!pr) return <PaneMessage>Loading…</PaneMessage>
  const refresh = () => {
    setRefreshing('…')
    dispatch(REFRESH, { pr: url }, { machine: machine.id })
      .then(() => { setRefreshing(false); refetch(); setRevision(n => n + 1) }, (failed: Error) => { console.error('github: refreshing failed:', failed); setRefreshing(failed.message) })
  }
  const live = pr.state === 'open' || pr.state === 'draft'
  const conflicting = live && pr.mergeable === 'conflicting'
  const where = machine.id === 'local' ? 'this machine' : machine.label
  const header = (
    <PaneHeader>
      {/* Short of room: the repo's name first, then Open on GitHub and Refresh shrink to their icons, then go, then Ask
          to merge (Archive this thread, once its own pull request merged), then the tabs (their choices in the ···). */}
      <PaneTabs label="Show" className="github-pane__tabs" options={TABS} value={tab} onChange={(next) => showTab(pr.url, next)} priority={60} />
      <PaneNote>{pr.repo}</PaneNote>
      {pr.state === 'open' && <PaneAction label="Ask to merge" icon={GitMergeIcon} priority={40} onClick={() => askToMerge(machine.id, thread.id, pr.url)} />}
      {offer && <PaneAction label={ARCHIVE_LABEL} icon={ArchiveIcon} priority={40} onClick={() => archiveThread(machine.id, thread.id)} />}
      <PaneAction label={refreshing === '…' ? 'Refreshing…' : 'Refresh'} icon={ArrowClockwiseIcon} priority={30} shrink={10} onClick={refresh} disabled={refreshing === '…'} />
      <PaneAction label="Open on GitHub" icon={ArrowSquareOutIcon} priority={20} shrink={10} onClick={() => window.open(tab === 'files' ? `${pr.url}/files` : pr.url, '_blank', 'noopener,noreferrer')} />
    </PaneHeader>
  )
  if (tab === 'files') {
    // A machine whose github is older than Files (1.1) has nothing to list them with.
    const files = has(machine, 'ext:github@^1.1') ? <FilesTab key={pr.url} machine={machine} thread={thread} pr={pr} /> : <PaneMessage>{machine.label}'s Superego is too old to list a pull request's files: update it.</PaneMessage>
    return <div className="github-pane is-files">{header}{files}</div>
  }
  // The verdict's tint: red while something fails, orange while changes are asked for.
  const tone = live && (pr.checks === 'failing' || conflicting) ? ' is-fail' : live && pr.reviews.some((r) => r.verdict === 'changes') ? ' is-changes' : ''
  return (
    <div className="github-pane" ref={overviewScroll}>
      {header}
      <div className="github-pane__body superego-selectable">
        <header className="github-pane__head">
          <h1 className="github-pane__title">{pr.title || `${pr.repo}#${pr.number}`}</h1>
          <div className="github-pane__sub">
            <span className={`github-state is-${pr.state ?? 'unknown'}`}>
              <PrGlyph state={pr.state} size={12} />
              {pr.state ? pr.state[0]!.toUpperCase() + pr.state.slice(1) : 'Unknown'}
            </span>
            {pr.author && <span className="github-pane__author">{pr.author}</span>}
            {pr.branch && <span className="github-pane__branches"><code className="github-branch">{pr.branch}</code> → <code className="github-branch">{pr.base}</code></span>}
          </div>
        </header>
        {pr.error && <div className="github-pane__problem">{problemText(pr.error, where)}</div>}
        {typeof refreshing === 'string' && refreshing !== '…' && <div className="github-pane__problem">Refreshing failed: {refreshing}</div>}
        {pr.state && (
          <div className={`github-pane__summary${tone}`}>
            <Road pr={pr} />
            <div><Summary pr={pr} /></div>
          </div>
        )}
        {data.conversation ? <Description text={data.conversation.body} />
          : <div className="github-pane__problem">Its description and conversation couldn't be fetched{pr.error ? '' : ': try Refresh'}.</div>}

        <div className="github-facts">
          {conflicting && (
            <Fact label="Conflicts">
              <div className="github-todo"><CheckGlyph result="fail" /><span className="github-todo__what">Conflicts with {pr.base ?? 'its base'}</span><span /><small>Merge or rebase it to resolve them</small></div>
            </Fact>
          )}
          {pr.checkList.length > 0 && <Fact label="Checks"><Checks checks={pr.checkList} open={supported(machine) ? id => showActivity(machine.id, thread.id, `${pr.url.split('/pull/')[0]}/actions/runs/${id}`) : undefined} /></Fact>}
          {(pr.reviews.length > 0 || pr.comments.length > 0 || live) && <Fact label="Reviews"><Reviews pr={pr} /></Fact>}
          {supported(machine) && <Delivery key={pr.url} machine={machine} thread={thread} pr={pr} refresh={revision} />}
          <Threads view={data} url={url} here={thread} machine={machine.id} />
        </div>

        {data.conversation && <Talk pr={pr} conversation={data.conversation} />}

        <div className="github-pane__meta">{pr.head && <>On <code>{pr.head.slice(0, 7)}</code> · </>}{pr.polledAt ? `updated ${ago(pr.polledAt)}` : 'not fetched yet'}</div>
      </div>
    </div>
  )
}

/** A row of the pane's facts: what it's about on the left, how it stands on the right. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="github-fact">
      <h2 className="github-fact__label">{label}</h2>
      <div className="github-fact__value">{children}</div>
    </section>
  )
}

/** Its checks: how many fail, run and passed in a line; what failed and what runs under it; what passed folded away. */
function Checks({ checks, open }: { checks: Check[]; open?: (id: number) => void }) {
  const failing = checks.filter((c) => c.result === 'fail')
  const running = checks.filter((c) => c.result === 'pending')
  const passed = checks.filter((c) => c.result === 'pass' || c.result === 'skipped')
  const counts = [
    failing.length > 0 && <b key="f" className="github-word is-fail">{failing.length} failing</b>,
    running.length > 0 && <b key="r" className="github-word is-pending">{running.length} running</b>,
    passed.length > 0 && <span key="p">{passed.length} passed</span>,
  ].filter(Boolean)
  const passedRows = passed.map((c) => (
    <div key={c.name} className="github-row">
      <CheckGlyph result={c.result} />
      {c.runId && open ? <button className="github-row__link" onClick={() => open(c.runId!)}>{c.name}</button> : c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a> : <span>{c.name}</span>}
      <span className="github-row__end">{c.result === 'skipped' ? 'skipped' : took(c)}</span>
    </div>
  ))
  // All passed: the line itself unfolds them.
  if (!failing.length && !running.length) {
    return <details className="github-fold"><summary><CheckGlyph result="pass" /> {plural(passed.length, 'check')} passed</summary>{passedRows}</details>
  }
  return <>
    <div className="github-fact__lead">{counts.flatMap((b, i) => i === 0 ? [b] : [' · ', b])}</div>
    {failing.map((c) => (
      <div key={c.name} className="github-todo">
        <CheckGlyph result="fail" />
        <span className="github-todo__what">{c.name}</span>
        <span className="github-todo__end">{took(c)}</span>
        <small>Failed{c.runId && open ? <> · <button className="github-row__link" onClick={() => open(c.runId!)}>View run</button></> : c.url && <> · <a href={c.url} target="_blank" rel="noreferrer">its run</a></>}{c.runId && <> · <code>gh run view {c.runId} --log-failed</code></>}</small>
      </div>
    ))}
    {running.map((c) => (
      <div key={c.name} className="github-row"><CheckGlyph result="pending" /><span>{c.name}</span><span className="github-row__end">{c.startedAt ? `started ${ago(c.startedAt)}` : 'queued'}</span></div>
    ))}
    {passed.length > 0 && <details className="github-fold"><summary>Show {passed.length} passed</summary>{passedRows}</details>}
  </>
}

/** Its reviews: changes asked for first, then the unresolved review comments, then the rest; or none yet. */
function Reviews({ pr }: { pr: PrDetail }) {
  if (!pr.reviews.length && !pr.comments.length) return <div className="github-pane__none">Waiting for review</div>
  const asked = pr.reviews.filter((r) => r.verdict === 'changes')
  const rest = pr.reviews.filter((r) => r.verdict !== 'changes')
  const review = (r: ReviewBy) => (
    <div key={r.who} className="github-row">
      <CommentGlyph tone={r.verdict === 'approved' ? 'approved' : r.verdict === 'changes' ? 'changes' : 'quiet'} />
      <span className="github-row__who">{r.who}</span>
      <span className={`github-row__end${r.verdict === 'approved' ? ' github-word is-pass' : r.verdict === 'changes' ? ' github-word is-changes' : ''}`}>
        {r.url ? <a href={r.url} target="_blank" rel="noreferrer">{verdictWord[r.verdict]}</a> : verdictWord[r.verdict]}
        {r.at ? <span className="github-row__when"> · {ago(r.at)}</span> : null}
      </span>
    </div>
  )
  return <>
    {asked.map(review)}
    {pr.comments.map((c, i) => (
      <div key={`comment:${i}`} className="github-todo">
        <CommentGlyph />
        <div className="github-todo__what github-todo__comment"><Markdown text={c.body} compact lines={4} /></div>
        <span />
        <small className="github-todo__where">
          {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.path}{c.line ? `:${c.line}` : ''}</a> : <>{c.path}{c.line ? `:${c.line}` : ''}</>}
          {' · '}{c.who}{c.outdated && <> · <span className="github-badge">outdated</span></>}
        </small>
      </div>
    ))}
    {rest.map(review)}
  </>
}

/**
 * Text folded to `height` (CSS) while it runs longer, "Show more" unfolding it. Measured as it changes (an image loaded,
 * the pane resized).
 */
function Folded({ height, children }: { height: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const outer = box.current
    const content = inner.current
    if (!outer || !content || open) return
    const measure = () => setLong(content.scrollHeight > outer.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(content)
    watch.observe(outer)
    return () => watch.disconnect()
  }, [open])
  return <>
    <div ref={box} className={`github-folded${!open && long ? ' is-folded' : ''}`} style={open ? undefined : { maxHeight: height }}>
      <div ref={inner}>{children}</div>
    </div>
    {(long || open) && <button type="button" className="github-folded__more" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
  </>
}

/** Others' words as GitHub shows them: Markdown with its HTML (sanitized), each newline a break. */
const Words = ({ text }: { text: string }) => <Markdown text={text} html breaks compact />

/** Its description, under its title: folded to a few lines while long. */
function Description({ text }: { text: string }) {
  if (!text.trim()) return <div className="github-pane__none">No description.</div>
  return <div className="github-pane__description"><Folded height="12em"><Words text={text} /></Folded></div>
}

/** What a review said, as its remark's head says it. */
const reviewWord: Record<ReviewBy['verdict'], string> = { approved: 'approved', changes: 'requested changes', commented: 'reviewed', dismissed: 'reviewed (dismissed)', pending: 'reviewed' }

/** Its conversation, oldest first: who, when (a link to it on GitHub), what; those before it on GitHub, a link there. */
function Talk({ pr, conversation }: { pr: PrDetail; conversation: Conversation }) {
  const { remarks, earlier } = conversation
  if (!remarks.length && !earlier) return null
  return (
    <section className="github-talks">
      <h2 className="github-pane__h">Conversation <span>{remarks.length || ''}</span></h2>
      {earlier > 0 && <a className="github-talk__earlier" href={pr.url} target="_blank" rel="noreferrer">Earlier comments on GitHub</a>}
      {remarks.map((r, i) => <Said key={r.url ?? i} remark={r} />)}
    </section>
  )
}

function Said({ remark: r }: { remark: Remark }) {
  const when = r.at ? ago(r.at) : ''
  return (
    <div className={`github-talk${r.verdict ? ` is-review is-${r.verdict}` : ''}`}>
      <div className="github-talk__head">
        {r.verdict ? <CommentGlyph tone={r.verdict === 'approved' ? 'approved' : r.verdict === 'changes' ? 'changes' : 'quiet'} /> : <CommentGlyph tone="quiet" />}
        <b>{r.who}</b>
        {r.verdict && <span className={r.verdict === 'approved' ? 'github-word is-pass' : r.verdict === 'changes' ? 'github-word is-changes' : ''}>{reviewWord[r.verdict]}</span>}
        <span className="github-talk__when">{r.url ? <a href={r.url} target="_blank" rel="noreferrer">{when || 'on GitHub'}</a> : when}</span>
      </div>
      {r.hidden ? <div className="github-pane__none">Hidden: {r.hidden}.</div> : <div className="github-talk__body"><Folded height="16em"><Words text={r.body} /></Folded></div>}
    </div>
  )
}

/** The threads that have it: on every machine the window reaches (by their facts), and this machine's archived ones. */
function Threads({ view, url, here, machine }: { view: PrView; url: string; here: ThreadInfo; machine: string }) {
  const all = useAllThreads()
  const machines = useMachines()
  const { select } = useSelection()
  const key = parsePr(url)?.key
  const live = Object.entries(all).flatMap(([machine, threads]) => (threads ?? [])
    .filter((t) => factsOf<GithubFacts>(t, about)?.prs.some((p) => sameRef(p.key, key))).map((thread) => ({ machine, id: thread.id, title: thread.title, archived: false })))
  const archived = view.threads.filter((t) => t.archived && !live.some((l) => l.id === t.id)).map((t) => ({ machine, ...t }))
  const listed = [...live, ...archived]
  if (!listed.length) return null
  return (
    <Fact label="Threads">
      {listed.map((t) => (
        <div key={`${t.machine}/${t.id}`} className="github-row">
          {t.id === here.id || t.archived ? <span>{t.title}</span> : <button type="button" className="github-row__link" onClick={() => select({ machine: t.machine, thread: t.id })}>{t.title}</button>}
          <span className="github-row__end">
            {t.id === here.id ? 'This thread' : t.archived ? 'Archived' : machines.length > 1 ? machines.find((m) => m.id === t.machine)?.label : ''}
          </span>
        </div>
      ))}
    </Fact>
  )
}
