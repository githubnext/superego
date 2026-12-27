// @vitest-environment happy-dom
// Collapsible file tree for DiffFilesView: folder compaction, relevance grouping, filtering, and click-to-select.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DiffFiles, type DiffEntry } from '../src/renderer/diffs/files.ts'
import { buildFileTree, DiffTree, groupByRelevance } from '../src/renderer/diffs/tree.tsx'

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

const file = (path: string, more: Partial<DiffEntry> = {}): DiffEntry => ({ path, change: 'modified', additions: 4, deletions: 1, ...more })

describe('buildFileTree', () => {
  it('compacts single-child directory chains and sorts folders ahead of files', () => {
    const tree = buildFileTree([
      file('README.md'),
      file('packages/app/src/renderer/diffs/tree.tsx'),
      file('packages/app/src/renderer/diffs/view.tsx'),
      file('packages/app/src/renderer/app.css'),
    ])
    expect(tree).toMatchObject([
      {
        kind: 'folder',
        name: 'packages/app/src/renderer',
        count: 3,
        children: [
          {
            kind: 'folder',
            name: 'diffs',
            count: 2,
            children: [
              { kind: 'file', name: 'tree.tsx', path: 'packages/app/src/renderer/diffs/tree.tsx' },
              { kind: 'file', name: 'view.tsx', path: 'packages/app/src/renderer/diffs/view.tsx' },
            ],
          },
          { kind: 'file', name: 'app.css', path: 'packages/app/src/renderer/app.css' },
        ],
      },
      { kind: 'file', name: 'README.md', path: 'README.md' },
    ])
  })
})

describe('groupByRelevance', () => {
  it('groups into non-empty relevance buckets in review order', () => {
    const groups = groupByRelevance([
      file('CHANGELOG.md'),
      file('src/parser.ts'),
      file('test/parser.test.ts'),
      file('pnpm-lock.yaml'),
      file('dist/bundle.min.js'),
    ])
    expect(groups.map((g) => [g.tier, g.label, g.files.map((f) => f.path)])).toEqual([
      ['code', 'Core', ['src/parser.ts']],
      ['meta', 'Docs & config', ['CHANGELOG.md']],
      ['test', 'Tests', ['test/parser.test.ts']],
      ['lockfile', 'Lockfiles', ['pnpm-lock.yaml']],
      ['generated', 'Generated', ['dist/bundle.min.js']],
    ])
  })
})

describe('DiffTree', () => {
  it('switches between Relevance and Folders, collapses sections, filters larger diffs, and reports clicks', async () => {
    const list = new DiffFiles(async () => undefined)
    list.set([
      file('packages/app/src/parser.ts'),
      file('packages/app/src/view.tsx'),
      file('CHANGELOG.md'),
      file('package.json'),
      file('test/parser.test.ts'),
      file('pnpm-lock.yaml'),
    ], 'k1')
    const onSelect = vi.fn()
    await draw(h(DiffTree, { files: list, activePath: 'packages/app/src/parser.ts', onSelect }))

    // Default Relevance view leads with Core files (no header) and puts secondary tiers behind hairline dividers.
    const dividers = () => [...container!.querySelectorAll('.diffs-tree__divider-label')].map((el) => el.textContent)
    expect(dividers()).toEqual(['Docs & config', 'Tests', 'Lockfiles'])
    expect(container!.querySelectorAll('.diffs-tree__core .diffs-tree__file')).toHaveLength(2)
    expect(container!.querySelector('.diffs-tree__file[aria-current="true"]')?.getAttribute('title')).toBe('packages/app/src/parser.ts')

    // Click a file to jump to it.
    await click(container!.querySelector('.diffs-tree__file[title="test/parser.test.ts"]'))
    expect(onSelect).toHaveBeenCalledWith('test/parser.test.ts')

    // Switch to Folders mode: compacted directory chain shown and collapsible.
    await click([...container!.querySelectorAll('.diffs-tree__modes button')].find((b) => b.textContent === 'Folders'))
    const folders = () => [...container!.querySelectorAll('.diffs-tree__folder-name')].map((el) => el.textContent)
    expect(folders()).toEqual(['packages/app/src', 'test'])
    await click(container!.querySelector('.diffs-tree__folder'))
    expect(container!.querySelector('.diffs-tree__file[title="packages/app/src/parser.ts"]')).toBeNull()

    // Search icon reveals filter input on demand for smaller diffs and narrows live.
    expect(container!.querySelector('.diffs-tree__filter input')).toBeNull()
    await click(container!.querySelector('.diffs-tree__search-btn'))
    const input = container!.querySelector<HTMLInputElement>('.diffs-tree__filter input')!
    expect(input).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'lock')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect([...container!.querySelectorAll('.diffs-tree__file')].map((el) => el.getAttribute('title'))).toEqual(['pnpm-lock.yaml'])
  })
})
