// @vitest-environment happy-dom
// Changes by intent, without the kit's list: each file with just the hunks a group shows, counted by them, and where a
// hunk is marked; and until a grouping comes, what grouping does, or the pane's own diff under a line saying why. Cards
// and the outline drawn are git's window test (extensions/git/test/intents-ui.test.ts).
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hunksOf, parseDiff, type IntentsAnswer } from '@superegotools/protocol'
import { hunkFiles, hunkStart, IntentDiff } from '../src/renderer/intents.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let container: HTMLElement | undefined
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove(); container = undefined })
const draw = async (node: ReactNode) => {
  container ??= document.body.appendChild(document.createElement('div'))
  root ??= createRoot(container)
  await act(async () => root!.render(node))
  return container
}
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click() })

const file = (path: string, ...hunks: string[][]) => [`diff --git a/${path} b/${path}`, 'index 1..2 100644', `--- a/${path}`, `+++ b/${path}`, ...hunks.flat()].join('\n')
const diff = [
  file('src/parse.ts', ['@@ -1,1 +1,2 @@', ' a', '+b'], ['@@ -10,1 +11,1 @@', '-c', '+d']),
  file('src/view.tsx', ['@@ -1,0 +1,1 @@', '+view']),
  file('test/parse.test.ts', ['@@ -1,0 +1,2 @@', '+t1', '+t2']),
].join('\n')

describe('the hunks, as the kit draws a diff', () => {
  it('lists only the files with hunks asked for, each counted by them, its patch theirs', () => {
    const files = hunkFiles(diff, new Set(['f0h1', 'f1h0']))
    expect(files.map(({ path, additions, deletions, hunks }) => ({ path, additions, deletions, hunks: hunks.map((h) => h.id) }))).toEqual([
      { path: 'src/parse.ts', additions: 1, deletions: 1, hunks: ['f0h1'] },
      { path: 'src/view.tsx', additions: 1, deletions: 0, hunks: ['f1h0'] },
    ])
    expect(files[0]!.patch).toEqual({ patch: '@@ -10,1 +11,1 @@\n-c\n+d' })
    // None asked for: every file, whole.
    expect(hunkFiles(diff).map((f) => [f.path, f.hunks.length, f.change])).toEqual([['src/parse.ts', 2, 'modified'], ['src/view.tsx', 1, 'modified'], ['test/parse.test.ts', 1, 'modified']])
  })

  it("marks a hunk where it starts: its first line on the new side, or the old one's for a hunk that only removes", () => {
    const [first, second] = hunksOf(parseDiff(diff)[0]!, 0)
    expect(hunkStart(first!)).toEqual({ side: 'new', line: 1 })
    expect(hunkStart(second!)).toEqual({ side: 'new', line: 11 })
    const removed = hunksOf(parseDiff(file('gone.ts', ['@@ -4,2 +3,0 @@', '-a', '-b']))[0]!, 0)[0]!
    expect(hunkStart(removed)).toEqual({ side: 'old', line: 4 })
  })
})

describe('until it is grouped', () => {
  const raw = h('div', { className: 'raw' }, 'the raw diff')
  type Shown = {
    data?: IntentsAnswer; error?: Error; loading?: boolean; grouping?: boolean; moved?: boolean; model?: string; direction?: 'cards' | 'outline'
    onDirection?(next: 'cards' | 'outline'): void; onOpenSettings?(): void
  }
  const shown = async ({ data, error, loading = false, grouping = false, moved, model, direction = 'cards', onDirection, onOpenSettings }: Shown) => {
    const onGroup = vi.fn()
    await draw(h(IntentDiff, { direction, data, error, loading, grouping, moved, model, onDirection, onOpenSettings, onGroup, children: raw }))
    return onGroup
  }
  const line = () => container!.querySelector('.intents-line')?.textContent
  const intro = () => container!.querySelector('.intents-intro')

  it('says what grouping does before spending anything, the model asked only on Group by intent', async () => {
    const onGroup = await shown({ data: { state: 'ungrouped', diff }, model: 'claude-opus-4-5' })
    expect(intro()!.textContent).toBe('Read these changes by intent'
      + 'Groups related hunks across files by purpose, ordered from foundations to tests and docs. Every line stays as it is.'
      + 'Group by intentRuns claude-opus-4-5 once on this diff.')
    expect(container!.querySelector('.raw')).toBeNull()
    expect(onGroup).not.toHaveBeenCalled()
    await click(container!.querySelector('.intents-intro__go'))
    expect(onGroup).toHaveBeenCalledOnce()
  })

  it('shows the resolved Quick model truthfully before clicking when the daemon provides it', async () => {
    await shown({
      data: { state: 'ungrouped', diff, model: 'openai/gpt-5.4-mini', by: 'quick' },
      model: 'Gemini 4 Neon',
    })
    expect(container!.querySelector('.intents-intro__text')!.textContent).toContain('Your Quick model')
    expect(container!.querySelector('.intents-intro__model')!.textContent).toBe('Runs openai/gpt-5.4-mini (Quick model) once on this diff.')
  })

  it('disables grouping upfront and offers Open Settings when unavailable', async () => {
    const onOpenSettings = vi.fn()
    const onGroup = await shown({
      data: { state: 'ungrouped', diff, unavailable: { message: 'Antigravity threads need a Quick model for this', hint: 'Pick a Quick model in Settings.' } },
      model: 'Gemini 4 Neon',
      onOpenSettings,
    })
    expect(container!.querySelector('.intents-intro__problem')!.textContent).toBe('Antigravity threads need a Quick model for this')
    expect(container!.querySelector('.intents-intro__hint')!.textContent).toBe('Pick a Quick model in Settings.')
    expect((container!.querySelector('.intents-intro__go') as HTMLButtonElement).disabled).toBe(true)
    expect(container!.querySelector('.intents-intro__model')).toBeNull()
    await click(container!.querySelector('.intents-intro__settings'))
    expect(onOpenSettings).toHaveBeenCalledOnce()
    expect(onGroup).not.toHaveBeenCalled()
  })

  it('says when the changes moved on since they were grouped, to group again', async () => {
    await shown({ data: { state: 'ungrouped', diff }, moved: true })
    expect(container!.querySelector('.intents-intro__title')!.textContent).toBe('The changes moved on since they were grouped')
    expect(container!.querySelector('.intents-intro__go')!.textContent).toBe('Group again')
    expect(container!.querySelector('.intents-intro__model')).toBeNull()
  })

  it('shows nothing while it looks for a grouping kept, then the raw diff while the model groups, saying so', async () => {
    await shown({ loading: true })
    expect(container!.textContent).toBe('')
    await shown({ data: { state: 'ungrouped', diff }, loading: true, grouping: true })
    expect(container!.querySelector('.raw')).not.toBeNull()
    expect(line()).toBe('Grouping by intent…')
  })

  it('says why it failed, with Retry, over the raw diff', async () => {
    const onGroup = await shown({ data: { state: 'ungrouped', diff }, error: new Error('Opus gave no answer in 180s'), grouping: true })
    expect(container!.querySelector('.raw')).not.toBeNull()
    expect(line()).toBe("Couldn't group by intent: Opus gave no answer in 180s Retry")
    await click(container!.querySelector('.intents-line__act'))
    expect(onGroup).toHaveBeenCalledOnce()
  })
})
