// @vitest-environment happy-dom
// The folder field (New thread's, New project's) over real daemons: what's typed as a path lists the folders in its
// folder on the machine picked (another one too), ⏎ or Tab completing one to go on into it; Browse… the system's picker
// on this computer, and the list itself on another machine.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { daemonMachine, mountUi, testDaemon, type TestDaemon, type TestWindow } from '../../sdk/src/testing.ts'

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const FIELD = '.new-thread [aria-label="Folder"]'
const folder = () => $<HTMLInputElement>(FIELD)!.value
const listed = () => $$('.folder-field__name').map((row) => row.textContent)
const lit = () => $('.folder-field__item.is-active .folder-field__name')?.textContent
const browse = () => [...document.querySelectorAll<HTMLButtonElement>('.new-thread button')].find((b) => b.textContent === 'Browse…')

let dir: string
let daemons: TestDaemon[] = []
let ui: TestWindow | undefined
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'superego-folder-field-'))
  for (const name of ['garden', 'gallery', 'ledger', '.hidden', 'garden/beds']) await mkdir(join(dir, name))
  await writeFile(join(dir, 'notes.md'), '')
})
afterEach(async () => {
  await ui?.unmount()
  ui = undefined
  await Promise.all(daemons.map((d) => d.close()))
  daemons = []
  await rm(dir, { recursive: true, force: true })
})

const pick = async (machine: string) => {
  const select = $<HTMLSelectElement>('.new-thread [aria-label="Machine"]')!
  select.value = machine
  select.dispatchEvent(new (select.ownerDocument.defaultView as unknown as typeof globalThis).Event('change', { bubbles: true }))
}

it("lists the folders in the folder typed on the machine picked, completes one with ⏎ or Tab, and keeps what's typed with none lit", async () => {
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  await box.thread(undefined, { cwd: join(dir, 'garden') })
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')] })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread')), 'the dialog')
  await pick('box')
  await ui.until(() => folder() === join(dir, 'garden'), "box's folder")

  // The folder itself: its folders, dotted ones and files left out, none lit; the recent one isn't listed twice.
  await ui.type(FIELD, `${dir}/`)
  await ui.until(() => listed().join() === 'gallery/,garden/,ledger/', 'the folders in it')
  expect(lit()).toBeUndefined()
  // A name narrows them, its first match lit; ⏎ completes it, a / after it, and lists what's in it.
  await ui.type(FIELD, `${dir}/ga`)
  await ui.until(() => listed().join() === 'gallery/,garden/', 'narrowed')
  expect(lit()).toBe('gallery/')
  await ui.key('down')
  await ui.key('enter')
  expect(folder()).toBe(`${dir}/garden/`)
  await ui.until(() => listed().join() === 'beds/', 'what garden has')
  // Tab completes too.
  await ui.type(FIELD, `${dir}/le`)
  await ui.until(() => lit() === 'ledger/', 'ledger lit')
  await ui.key('tab')
  expect(folder()).toBe(`${dir}/ledger/`)
  // ⏎ with none lit keeps it: the list closes, the dialog stays.
  await ui.key('enter')
  expect(listed()).toEqual([])
  expect(folder()).toBe(`${dir}/ledger/`)
  expect($('.new-thread')).toBeTruthy()

  // A dot lists the dotted ones.
  await ui.type(FIELD, `${dir}/.h`)
  await ui.until(() => listed().join() === '.hidden/', 'the dotted one')
  // One that isn't there says so.
  await ui.type(FIELD, `${dir}/nowhere/`)
  await ui.until(() => $('.folder-field__problem')?.textContent === `${dir}/nowhere/ isn't there`, 'why nothing is listed')

  // Every call went to box, none to this computer.
  expect(ui.calls.filter((c) => c.method === 'action.run' && c.params.id === 'file.folders').every((c) => c.machine === 'box')).toBe(true)
})

it('browses another machine in the list, from the folder typed; on this computer, with the system’s picker', async () => {
  const local = await testDaemon({ model: 'echo' })
  const box = await testDaemon({ model: 'echo' })
  daemons = [local, box]
  const picked: unknown[] = []
  ui = await mountUi({ window: true, machines: [local, daemonMachine(box, 'box')], desktop: { 'app.pickFolder': (params) => { picked.push(params); return join(dir, 'ledger') } } })
  await ui.key('mod+n')
  await ui.until(() => Boolean($('.new-thread')), 'the dialog')

  await ui.type(FIELD, '~/somewhere')
  browse()!.click()
  await ui.until(() => folder() === join(dir, 'ledger'), 'the folder picked')
  expect(picked).toEqual([{ defaultPath: '~/somewhere' }])

  await pick('box')
  await ui.type(FIELD, dir)
  browse()!.click()
  await ui.until(() => listed().join() === 'gallery/,garden/,ledger/', "the folder's folders, on box")
  expect(folder()).toBe(`${dir}/`)
  expect(picked).toHaveLength(1)
})
