import type { Detail, Follow, Item } from './activity.ts'

// Keep just the cursors with the thread. Neither comments nor delivery histories belong in facts.
export type Tracked = Follow & { cursor: { pending?: News[]; noticeError?: string; comment?: string; authors?: string[]; delivery?: Record<string, string>; until?: number } }
export const publicFollow = ({ cursor, ...follow }: Tracked): Follow => cursor.noticeError ? { ...follow, error: cursor.noticeError } : follow
export const deliveryWindow = 24 * 3600_000
const outcome = (item: Item) => item.tone === 'fail' ? 'failed' : item.tone === 'pass' ? 'passed' : 'finished'
export type News = { id: string; events: string[]; headline: string; failed?: boolean; job?: number }

/** The first snapshot is a baseline. A run already finished when first seen *after* merge is news. */
export function advance(detail: Detail, events: string[], wake: boolean, before?: Tracked, checkedAt = Date.now()) {
  const { item } = detail
  const cursor: Tracked['cursor'] = { ...before?.cursor }
  // Only retained subscriptions compare against the previous snapshot. Keep undelivered
  // changes alongside the cursor, including changes discovered during an edit.
  const news = (cursor.pending ?? []).filter(n => n.events.some(e => events.includes(e)))
  delete cursor.pending
  if (!news.length) delete cursor.noticeError
  const watches = (event: string) => before?.events.includes(event) && events.includes(event)
  const failed = item.tone === 'fail'
  if (item.kind === 'issue') {
    if (watches('state') && before?.item.state !== item.state) news.push({ id: crypto.randomUUID(), events: ['state'], headline: `Issue #${item.id} ${item.state.toLowerCase() === 'closed' ? 'closed' : 'reopened'}` })
    if (detail.comments) {
      // Brief reads include only the newest comment. A deletion can move it backwards.
      const latest = detail.comments.at(-1)
      if (latest && latest.at >= (cursor.comment ?? '')) {
        const authors = latest.at === cursor.comment ? cursor.authors ?? [] : []
        if (!authors.includes(latest.author)) {
          if (watches('comments')) news.push({ id: crypto.randomUUID(), events: ['comments'], headline: `New comment on issue #${item.id}` })
          cursor.comment = latest.at
          cursor.authors = [...authors, latest.author]
        }
      }
    }
  } else if (item.kind === 'run') {
    if (watches('finished') && item.tone !== 'pending' && (before?.item.tone === 'pending' || before?.item.attempt !== item.attempt)) {
      const job = detail.jobs?.find(j => j.tone === 'fail')?.id
      news.push({ id: crypto.randomUUID(), events: ['finished'], headline: `Run #${item.id} ${outcome(item)}`, failed, ...(job ? { job } : {}) })
    }
  } else if (item.kind === 'deployment') {
    if (detail.warning && item.state === 'unknown' && before) return { follow: { ...before, events, wake, checkedAt, error: detail.warning, cursor: { ...cursor, pending: news } }, news }
    if (watches('status') && before?.item.state !== item.state) news.push({ id: crypto.randomUUID(), events: ['status'], headline: `Deployment #${item.id} ${failed ? 'failed' : item.tone === 'pass' ? 'succeeded' : 'changed status'}`, failed })
  } else if (detail.mergeSha || item.state.toLowerCase() === 'merged') {
    const merged = Date.parse(detail.mergedAt ?? '')
    if (Number.isFinite(merged)) cursor.until = merged + deliveryWindow
    if (cursor.until === undefined) throw new Error('GitHub did not return the merge time')
    if (checkedAt >= cursor.until) return { follow: { url: item.url, item, events, wake, checkedAt, cursor }, news: [] }
    const seen = { ...cursor.delivery }
    for (const child of detail.delivery ?? []) {
      const key = `${child.url.toLowerCase()}@${child.attempt ?? 1}`
      if (child.state === 'unknown' || seen[key] === child.state) continue
      seen[key] = child.state
      const run = child.kind === 'run'
      const failed = child.tone === 'fail'
      const matches: string[] = []
      if (failed && watches('failure')) matches.push('failure')
      if (run && watches('ci') && child.tone !== 'pending' && !child.subtitle?.startsWith('workflow_run')) matches.push('ci')
      if (!run && watches('deployment')) matches.push('deployment')
      if (matches.length) {
        news.push({ id: crypto.randomUUID(), events: matches, headline: `${run ? 'Run' : 'Deployment'} #${child.id} ${child.tone === 'pending' ? 'pending' : outcome(child)} after #${item.id} merged`, failed })
      }
    }
    cursor.delivery = Object.fromEntries(Object.entries(seen).slice(-200))
  }
  if (news.length) cursor.pending = news
  const error = detail.warning ?? (item.kind === 'pr' && item.state === 'merged' && !detail.mergeSha ? detail.evidence : undefined)
  const follow: Tracked = { url: item.url, item, events, wake, checkedAt, cursor, ...(error ? { error } : {}) }
  return { follow, news }
}
