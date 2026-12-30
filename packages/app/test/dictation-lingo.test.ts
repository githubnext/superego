import { describe, expect, it } from 'vitest'
import { MESSAGE_ENTRY, type Pane } from '@superegotools/protocol'
import type { EntryRecord } from '@earendil-works/pi-durable'
import { extractPanePaths, extractRecentTexts, snapDictationLingo, type LingoContext } from '../src/renderer/dictation-lingo.ts'

describe('snapDictationLingo', () => {
  const context: LingoContext = {
    cwd: '/Users/mikker/dev/gh/superego',
    threadTitle: 'iOS Bundled Dictation on Superego',
    recentMessages: [
      'Landed `SUPEREGO_WEB_PAIR_CODE` on `main` and synced `workbox`.',
      'Check `DictationLab` and `TestFlight` builds with `fleet-ship` and `Parakeet`.',
    ],
    panePaths: ['packages/app/src/renderer/composer-box.tsx', 'packages/app/src/renderer/web-bridge.ts'],
  }

  it('snaps space-split and mis-cased project/thread terms while preserving punctuation', () => {
    const raw = 'Can we push the dictation lab changes to work box and rebuild super ego for test flight?'
    expect(snapDictationLingo(raw, context)).toBe(
      'Can we push the DictationLab changes to workbox and rebuild Superego for TestFlight?',
    )
  })

  it('snaps hyphenated, dotted, and mixed-case terms including 3-word file names', () => {
    expect(snapDictationLingo('Run fleet ship after checking composer box tsx and para keet on ios.', context)).toBe(
      'Run fleet-ship after checking composer-box.tsx and Parakeet on iOS.',
    )
  })

  it('never snaps across sentence/clause punctuation', () => {
    expect(snapDictationLingo('Fix the work, box it up, and ship it.', context)).toBe(
      'Fix the work, box it up, and ship it.',
    )
  })

  it('avoids false positives on common short and English words from title or backticks', () => {
    const commonContext: LingoContext = {
      cwd: '/tmp/app',
      threadTitle: 'Bundled Dictation File Test',
      recentMessages: ['Updated `main`, `app`, `test`, `file`, and `code` for `Cubicle`.'],
    }
    expect(snapDictationLingo('this bundled dictation test file in main code works in cubicle', commonContext)).toBe(
      'this bundled dictation test file in main code works in Cubicle',
    )
  })

  it('prefers explicit casing from backticks and title over lowercase cwd basename', () => {
    const raw = 'restart superego now'
    expect(snapDictationLingo(raw, context)).toBe('restart Superego now')
  })

  it('extracts recent message texts and open pane paths cleanly', () => {
    const entries = [
      { id: 1, kind: MESSAGE_ENTRY, model: [{ role: 'user', content: 'Check `workbox`' }] },
      { id: 2, kind: 'other' },
      { id: 3, kind: MESSAGE_ENTRY, model: [{ role: 'assistant', content: [{ type: 'text', text: 'Done with `DictationLab`' }, { type: 'toolCall' }] }] },
    ] as unknown as EntryRecord[]
    expect(extractRecentTexts(entries, 10)).toEqual(['Done with `DictationLab`', 'Check `workbox`'])

    const panes: Pane[] = [
      { id: 'p1', kind: 'editor', params: { path: 'packages/app/src/renderer/composer-view.tsx' }, title: 'composer-view.tsx' },
      { id: 'p2', kind: 'terminal', params: {} },
    ]
    expect(extractPanePaths(panes)).toEqual(['packages/app/src/renderer/composer-view.tsx', 'composer-view.tsx'])
  })

  it('runs well under 1 ms per transcript', () => {
    const raw = 'Can we push the dictation lab changes to work box and rebuild super ego for test flight?'
    // Warm up JIT.
    for (let i = 0; i < 20; i++) snapDictationLingo(raw, context)
    const runs = 200
    const start = performance.now()
    for (let i = 0; i < runs; i++) snapDictationLingo(raw, context)
    const avgMs = (performance.now() - start) / runs
    expect(avgMs).toBeLessThan(1)
  })
})
