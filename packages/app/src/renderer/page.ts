// This page, among the others of this window's storage (another window, a tab): whether the one something was left by is
// still there, waiting for its answer. Each holds a lock by its name for as long as it lives. Where there are none (a page
// served over plain http), the page this one came in the place of is gone (the tab's own storage says which), and any
// other is taken for gone after a minute.
import { newId } from './new-id.ts'

const GONE_AFTER = 60_000
const lockOf = (page: string) => `superego.page.${page}`
const replaced = new Set<string>()
let page = '', leave = () => {}
function arrive() {
  page = newId()
  try {
    const before = sessionStorage.getItem('superego.page')
    if (before) replaced.add(before)
    sessionStorage.setItem('superego.page', page)
  } catch { /* No storage for the tab: a minute then, as for any other's. */ }
  const gone = new Promise<void>((resolve) => { leave = resolve })
  globalThis.navigator?.locks?.request(lockOf(page), () => gone).catch((error: unknown) => console.warn('This page couldn’t say it’s here', error))
}
arrive()
export const thisPage = () => page

/** Which of these pages are gone, given when something was last heard of each. */
export async function pagesGone(left: readonly { page: string; since: number }[]): Promise<Set<string>> {
  const others = left.filter((p) => p.page !== page)
  if (!others.length) return new Set()
  const locks = globalThis.navigator?.locks
  const held = locks && new Set((await locks.query()).held?.map((lock) => lock.name))
  return new Set(others.filter((p) => held ? !held.has(lockOf(p.page)) : replaced.has(p.page) || p.since + GONE_AFTER < Date.now()).map((p) => p.page))
}

/** The page gone, and a new one in its place (tests). */
export function resetPage() { leave(); arrive() }
