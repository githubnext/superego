// A lane's review as each forge's extension puts it in a thread's facts (`facts.github.prs`, `facts.reforge.changes`),
// in every state the board draws: what review.test.ts, graph.test.ts and reviews.test.ts share.

/** GitHub's `PrFact`: a pull request on `branch`, as `how` it came to the thread. */
export const pr = (n: number, more: Record<string, unknown> = {}) => ({
  key: `github.com/acme/app#${n}`, url: `https://github.com/acme/app/pull/${n}`, number: n, repo: 'acme/app', title: `PR ${n}`,
  state: 'open', branch: 'superego/feature', checks: 'pending', failing: 0, review: 'required', unresolved: 0, how: 'created', at: n,
  ...more,
})

/** Reforge's `ChangeFact`: a Change on `head`, as `how` it came to the thread. */
export const change = (n: number, more: Record<string, unknown> = {}) => ({
  key: `acme/app#${n}`, url: `https://reforge.build/acme/app/changes/${n}`, number: n, repo: 'acme/app', title: `Change ${n}`,
  state: 'open', head: 'superego/feature', base: 'main', checks: 'pending', failing: 0, review: 'none', how: 'created', at: n,
  ...more,
})

/** A thread's facts with these pull requests and Changes, and its worktree on `branch`. */
export const facts = ({ prs = [], changes = [], branch }: { prs?: object[]; changes?: object[]; branch?: string }) => ({
  ...(prs.length ? { github: { prs } } : {}),
  ...(changes.length ? { reforge: { changes } } : {}),
  ...(branch ? { worktrees: { path: '/tmp/x', branch, root: '/tmp/main' } } : {}),
})

/** Every state, for each forge: pending, failing, approved, unavailable, merged, squash-merged and closed. */
export const GITHUB = {
  pending: pr(1),
  failed: pr(2, { checks: 'failing', failing: 2, review: 'changes' }),
  approved: pr(3, { checks: 'passing', review: 'approved' }),
  unavailable: pr(4, { checks: 'none', review: 'none', state: undefined, title: undefined, error: { kind: 'missing', message: "gh isn't installed" } }),
  merged: pr(5, { state: 'merged', checks: 'passing', review: 'approved' }),
  squashed: pr(6, { state: 'merged', checks: 'passing', review: 'approved' }),
  closed: pr(7, { state: 'closed' }),
}
export const REFORGE = {
  pending: change(1),
  failed: change(2, { checks: 'failing', failing: 1, review: 'changes' }),
  approved: change(3, { checks: 'passing', review: 'approved' }),
  unavailable: change(4, { state: undefined, error: 'Reforge says 503' }),
  merged: change(5, { state: 'merged', checks: 'passing', review: 'approved' }),
  squashed: change(6, { state: 'merged', checks: 'passing', review: 'approved' }),
  closed: change(7, { state: 'closed' }),
}
