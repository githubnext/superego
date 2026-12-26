// A lane's review, read off threads' facts (review.ts): either forge's in one shape, bound to a lane only by its own
// branch's one review or by the name Lead gives it, said in a line, opened in its pane; and the push rule in words.
import { describe, expect, it } from 'vitest'
import { laneReviewOf, namedIn, ownIn, pushPrompt, pushRuleFor, pushWords, reviewFactsOf, reviewNameOf, reviewPane, reviewTone, reviewWords, unfollowed, whereTo, withoutSecrets } from '../review.ts'
import type { LaneReview } from '../shared.ts'
import { change, facts, GITHUB, pr, REFORGE } from './review-fixtures.ts'

const line = (f: object, more: Partial<LaneReview> = {}) => {
  const r = { ...laneReviewOf(reviewFactsOf(facts({ prs: 'branch' in f ? [f] : [], changes: 'head' in f ? [f] : [] }))[0]!, 'branch'), ...more }
  return `${r.provider === 'github' ? 'PR' : 'Change'} #${r.number} · ${reviewWords(r).join(' · ')}`
}

describe("a thread's reviews", () => {
  it('reads both forges into one shape, own or not', () => {
    const read = reviewFactsOf(facts({ prs: [GITHUB.approved, pr(9, { how: 'lane' })], changes: [REFORGE.failed] }))
    expect(read).toEqual([
      expect.objectContaining({ provider: 'github', key: 'github.com/acme/app#3', number: 3, own: true, state: 'open', checks: 'passing', review: 'approved', branch: 'superego/feature' }),
      expect.objectContaining({ provider: 'github', number: 9, own: false }),
      expect.objectContaining({ provider: 'reforge', key: 'acme/app#2', number: 2, own: true, checks: 'failing', failing: 1, review: 'changes', branch: 'superego/feature', base: 'main' }),
    ])
    expect(reviewFactsOf(undefined)).toEqual([])
    expect(reviewFactsOf({ github: { prs: [{ nope: 1 }] }, reforge: 'odd' })).toEqual([])
  })

  it('says every state of each forge in a line, unknown never green', () => {
    expect(Object.fromEntries(Object.entries(GITHUB).map(([k, f]) => [k, line(f)]))).toEqual({
      pending: 'PR #1 · open · checks running · review required',
      failed: 'PR #2 · open · 2 failing · changes requested',
      approved: 'PR #3 · open · checks pass · approved',
      unavailable: "PR #4 · unavailable: gh isn't installed",
      merged: 'PR #5 · merged, confirming',
      squashed: 'PR #6 · merged, confirming',
      closed: 'PR #7 · closed, not merged',
    })
    expect(Object.fromEntries(Object.entries(REFORGE).map(([k, f]) => [k, line(f)]))).toEqual({
      pending: 'Change #1 · open · checks running',
      failed: 'Change #2 · open · 1 failing · changes requested',
      approved: 'Change #3 · open · checks pass · approved',
      unavailable: 'Change #4 · unavailable: Reforge says 503',
      merged: 'Change #5 · merged, confirming',
      squashed: 'Change #6 · merged, confirming',
      closed: 'Change #7 · closed, not merged',
    })
    expect(line(pr(1, { state: 'draft', checks: 'none', review: 'none' }))).toBe('PR #1 · draft · no checks')
    // Landed (merged into its base, confirmed), merged elsewhere, or newer work since.
    expect(line(GITHUB.squashed, { landed: { base: 'main', head: 'abc', at: 1 } })).toBe('PR #6 · merged into main')
    expect(line(REFORGE.merged, { landed: { base: 'main', at: 1 }, newer: true })).toBe('Change #5 · merged into main · newer work not in it')
    expect(line(GITHUB.merged, { elsewhere: 'release' })).toBe("PR #5 · merged into release, not the base it's for")
    expect(line(GITHUB.merged, { unrelated: 'PR #5 was opened before this lane started' })).toBe("PR #5 · merged, but not this lane's work: PR #5 was opened before this lane started")
    expect(line(GITHUB.merged, { unavailable: 'gh failed' })).toBe('PR #5 · merged, not confirmed: gh failed')
    // A stale state is said stale.
    expect(line(pr(1, { error: { kind: 'rate-limited', message: 'rate-limited' } }))).toBe('PR #1 · open · checks running · review required · stale: rate-limited')
  })

  it('tones a line by what it needs', () => {
    const tone = (f: object, more: Partial<LaneReview> = {}) => reviewTone({ ...laneReviewOf(reviewFactsOf(facts({ prs: [f] }))[0]!, 'branch'), ...more })
    expect([tone(GITHUB.pending), tone(GITHUB.failed), tone(GITHUB.approved), tone(GITHUB.unavailable), tone(GITHUB.closed), tone(GITHUB.merged, { landed: { base: 'main', at: 1 } })])
      .toEqual(['waiting', 'problem', 'waiting', 'unknown', 'problem', 'landed'])
  })

  it("opens in its forge's pane", () => {
    const [gh, rf] = reviewFactsOf(facts({ prs: [GITHUB.approved], changes: [REFORGE.approved] })).map((f) => laneReviewOf(f, 'branch'))
    expect(reviewPane(gh!)).toEqual({ kind: 'pull-request', params: { url: 'https://github.com/acme/app/pull/3' } })
    expect(reviewPane(rf!)).toEqual({ kind: 'reforge-change', params: { repo: 'acme/app', number: 3 } })
  })
})

describe('binding a review to its lane', () => {
  const branch = 'superego/feature'
  it("binds the one review its own branch has, of either forge", () => {
    expect(ownIn(reviewFactsOf(facts({ prs: [GITHUB.pending] })), branch)).toMatchObject({ fact: { number: 1, provider: 'github' } })
    expect(ownIn(reviewFactsOf(facts({ changes: [REFORGE.pending] })), branch)).toMatchObject({ fact: { number: 1, provider: 'reforge' } })
    // Opened by its branch (found there) counts as its own too.
    expect(ownIn(reviewFactsOf(facts({ prs: [pr(3, { how: 'branch' })] })), branch)).toMatchObject({ fact: { number: 3 } })
  })

  it("never binds one that isn't its own, nor on another branch, nor by being newest", () => {
    // Followed only (a lane's link on its lead, attached by hand or by the agent): not its own.
    for (const how of ['lane', 'hand', 'agent']) expect(ownIn(reviewFactsOf(facts({ prs: [pr(1, { how })] })), branch)).toBeUndefined()
    expect(ownIn(reviewFactsOf(facts({ prs: [pr(1, { branch: 'other' })] })), branch)).toBeUndefined()
    // No branch (no worktree): nothing to match.
    expect(ownIn(reviewFactsOf(facts({ prs: [GITHUB.pending] })), undefined)).toBeUndefined()
    // Two open on its branch (a fork's and upstream's, or both forges'): ambiguous, never the newest.
    const two = reviewFactsOf(facts({ prs: [pr(1), pr(2, { at: 99 })] }))
    expect(ownIn(two, branch)).toMatchObject({ ambiguous: [{ number: 1 }, { number: 2 }] })
    expect(ownIn(reviewFactsOf(facts({ prs: [pr(1)], changes: [change(1)] })), branch)).toHaveProperty('ambiguous')
    // A closed one and its successor: the one not closed.
    expect(ownIn(reviewFactsOf(facts({ prs: [pr(1, { state: 'closed' }), pr(2)] })), branch)).toMatchObject({ fact: { number: 2 } })
  })

  it('finds one Lead names, by URL, key, owner/repo#n or #n', () => {
    const all = reviewFactsOf(facts({ prs: [pr(12, { how: 'lane' })], changes: [change(7, { how: 'hand' })] }))
    for (const name of ['https://github.com/acme/app/pull/12', 'https://github.com/acme/app/pull/12/files', 'github.com/acme/app#12', 'acme/app#12', '#12', '12']) {
      expect(namedIn(all, reviewNameOf(name)!), name).toMatchObject({ fact: { provider: 'github', number: 12 } })
    }
    for (const name of ['https://reforge.build/acme/app/changes/7', 'https://nexthub.sh/acme/app/changes/7', 'acme/app#7']) {
      expect(namedIn(all, reviewNameOf(name)!), name).toMatchObject({ fact: { provider: 'reforge', number: 7 } })
    }
    expect(namedIn(all, reviewNameOf('other/app#12')!)).toBeUndefined()
    expect(namedIn(all, reviewNameOf('https://ghe.acme.com/acme/app/pull/12')!)).toBeUndefined()
    // The same number on both forges: ambiguous unless the name says which.
    const both = reviewFactsOf(facts({ prs: [pr(3)], changes: [change(3)] }))
    expect(namedIn(both, reviewNameOf('#3')!)).toHaveProperty('ambiguous')
    expect(namedIn(both, reviewNameOf('https://reforge.build/acme/app/changes/3')!)).toMatchObject({ fact: { provider: 'reforge' } })
    expect(reviewNameOf('the big one')).toBeUndefined()
  })

  it('keeps a named one nobody follows, unavailable, saying why', () => {
    expect(unfollowed(reviewNameOf('https://github.com/acme/app/pull/12')!, 'https://github.com/acme/app/pull/12', 'not followed')).toMatchObject({
      provider: 'github', key: 'github.com/acme/app#12', number: 12, url: 'https://github.com/acme/app/pull/12', bound: 'lead', unavailable: 'not followed',
    })
  })
})

describe('the push rule', () => {
  const grant = { remote: 'origin', url: 'git@github.com:acme/app.git', at: 1 }
  it('asks every time unless the user granted a remote, and says what the grant never covers', () => {
    expect(pushPrompt(undefined)).toContain('no standing permission')
    expect(pushPrompt({})).toContain('Ask the user before every push')
    expect(pushPrompt(undefined)).toContain('Their own message asking for one ("push it", "ship", the ship skill) is that ask answered')
    expect(pushPrompt({})).toContain("you can't give it yourself")
    const on = pushPrompt({ remote: 'origin', url: 'git@github.com:acme/app.git' }, 'trunk')
    expect(on).toContain("push your lanes' review branches to `origin` (git@github.com:acme/app.git, its only push URL)")
    expect(on).toContain('publishing a new review branch')
    expect(on).toContain('fast-forward updates')
    expect(on).toContain('git remote get-url --push --all origin')
    for (const never of ['trunk or any branch', 'any other remote', 'force pushes', 'merging', 'tags and releases', 'Stricter rules']) expect(on).toContain(never)
    expect(pushPrompt({ remote: 'origin', problem: 'origin points to x now (granted for y)' })).toContain('but origin points to x now (granted for y). Ask the user before every push')
    expect(pushWords(undefined)).toBe('Asks before every push.')
    expect(pushWords({ remote: 'origin', url: 'git@github.com:acme/app.git' })).toBe('Pushes review branches to origin')
    expect(pushWords({ remote: 'fork', url: 'https://github.com/me/app.git', base: 'trunk' }, true)).toBe('Pushes review branches to fork (github.com/me/app) without asking. Never trunk, another remote, a force push, a merge or a release.')
    expect(pushWords({ remote: 'origin', problem: 'this repository has no remote origin now' })).toBe('Asks before every push: origin changed since you allowed it')
    expect(pushWords({ remote: 'origin', problem: 'this repository has no remote origin now' }, true)).toBe('Asks before every push: this repository has no remote origin now.')
  })

  it('holds a grant only while its remote pushes to the one URL pinned', () => {
    expect(pushRuleFor(undefined, ['git@github.com:acme/app.git'])).toEqual({})
    expect(pushRuleFor(grant, ['git@github.com:acme/app.git'])).toEqual({ remote: 'origin', url: 'git@github.com:acme/app.git' })
    expect(pushRuleFor(grant, ['git@github.com:evil/app.git'])).toEqual({ remote: 'origin', problem: 'origin points to git@github.com:evil/app.git now (granted for git@github.com:acme/app.git)' })
    expect(pushRuleFor(grant, ['git@github.com:acme/app.git', 'git@github.com:evil/app.git']).problem).toBe('origin pushes to 2 URLs now (git@github.com:acme/app.git, git@github.com:evil/app.git), granted for git@github.com:acme/app.git alone')
    expect(pushRuleFor(grant, undefined).problem).toBe('this repository has no remote origin now (granted for git@github.com:acme/app.git)')
  })

  it('keeps secrets out of a URL it shows', () => {
    expect(withoutSecrets('https://x:token@github.com/me/app.git')).toBe('https://github.com/me/app.git')
    expect(withoutSecrets('https://github.com/me/app.git?access_token=abc')).toBe('https://github.com/me/app.git')
    expect(whereTo('https://x:token@github.com/me/app.git?access_token=abc')).toBe('github.com/me/app')
    expect(whereTo('git@github.com:acme/app.git')).toBe('github.com/acme/app')
  })
})
