// @vitest-environment happy-dom
// processes in the window drawn whole over a real daemon: a report in the transcript is one quiet line (how it ended, a
// failure's last line) folded as a tool call's row is, opening to its last lines on a click.
import { afterEach, describe, expect, it } from 'vitest'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from '@superegotools/sdk/testing'
import { processesExtension } from '../src/daemon.ts'
import processesUi from '../src/ui.tsx'

const processes = processesExtension({ shell: '/bin/sh', batching: { quietMs: 50, maxMs: 300 } })
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)

let daemon: TestDaemon | undefined
let ui: TestWindow | undefined
afterEach(async () => { await ui?.unmount(); ui = undefined; await daemon?.close(); daemon = undefined })

describe.skipIf(process.platform === 'win32')('a report in the transcript', () => {
  it.each(['server', 'task'])('folds a %s to one line and opens to its last lines on a click', async (kind) => {
    daemon = await testDaemon({ extensions: [processes], model: [
      callTool('process_start', { command: 'sleep 1; echo building; echo "src/a.ts(1,2): error TS2322"; exit 3', name: 'build', kind }),
      say('Started it.'),
      say('It failed.'),
    ] })
    const thread = await daemon.thread('Build it')
    ui = await mountUi({ window: true, extensions: [processesUi], machines: [daemon], select: { thread: thread.id } })
    await ui.until(() => Boolean($('.notice .processes-report')), 'the report', 10_000)
    expect($('.notice .msg__by')).toBeNull()
    expect($('.notice--inline .notice__actions button')?.textContent).toBe(kind === 'server' ? 'Restart' : undefined)
    const report = $('.processes-report__fold') as HTMLDetailsElement
    expect(report.tagName).toBe('DETAILS')
    expect(report.open).toBe(false)
    const head = report.querySelector('summary')!
    expect(head.querySelector('.processes-report__title')!.textContent).toBe('build')
    // How it ended, and a failure's last line beside it.
    expect(head.querySelector('.processes-report__how')!.textContent).toMatch(/^exited with 3 after \d+s · src\/a\.ts\(1,2\): error TS2322$/)
    // Open shows it in the pane, and leaves the fold as it was: it's beside the line, not in what folds.
    expect(report.contains($('.processes-report__open'))).toBe(false)
    if (kind === 'task') expect($('.processes-chip')).toBeNull()
    await ui.window!.click('Open')
    await ui.until(() => Boolean($('.processes-pane')), 'the pane')
    expect(report.open).toBe(false)
    // A click on the line opens it to its output, selectable.
    head.click()
    await ui.until(() => report.open, 'opened')
    expect(report.querySelector('.processes-report__tail')!.textContent).toContain('building\nsrc/a.ts(1,2): error TS2322')
    expect(report.querySelector('.processes-report__tail')!.classList.contains('superego-selectable')).toBe(true)
  })
})
