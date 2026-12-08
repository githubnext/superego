// @vitest-environment happy-dom
// Saving a file the window has: on the desktop, the app's save dialog and a write in its main process; in a browser,
// its save picker, else a download.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { SuperegoBridge } from '../src/shared/bridge.ts'

const dialog = { showSaveDialog: vi.fn() }
vi.mock('electron', () => ({ dialog, shell: {} }))
const { saveFile: saveOnDesktop } = await import('../src/main/app-endpoint.ts')
const { saveFile } = await import('../src/renderer/save-file.ts')

const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255, 7])
const blob = () => new Blob([bytes], { type: 'image/png' })

afterEach(() => {
  vi.restoreAllMocks()
  dialog.showSaveDialog.mockReset()
  delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker
})

it('saves on the desktop where the dialog says, its bytes from the window; nothing when cancelled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'save-file-'))
  try {
    const browser = { isDestroyed: () => false }
    const at = join(dir, 'r1a-dense-rows.png')
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: at })
    const calls: [string, string, unknown][] = []
    window.superego = { call: async (machine: string, method: string, params: { name: string; data: string }) => {
      calls.push([machine, method, params])
      return saveOnDesktop({ browser } as never, params)
    } } as unknown as SuperegoBridge
    expect(await saveFile('r1a-dense-rows.png', async () => blob())).toBe(true)
    expect(calls.map(([machine, method]) => [machine, method])).toEqual([['app', 'app.saveFile']])
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(browser, { defaultPath: 'r1a-dense-rows.png', filters: [{ name: 'PNG', extensions: ['png'] }] })
    expect(new Uint8Array(await readFile(at))).toEqual(bytes)

    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
    expect(await saveFile('r1a-dense-rows.png', async () => blob())).toBe(false)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('in a browser, asks its save picker first, then reads and writes; cancelled, reads nothing', async () => {
  window.superego = { web: true } as SuperegoBridge
  const written: Blob[] = []
  const order: string[] = []
  const picker = vi.fn(async () => { order.push('picked'); return { createWritable: async () => ({ write: async (data: Blob) => { written.push(data) }, close: async () => { order.push('closed') } }) } })
  Object.assign(window, { showSaveFilePicker: picker })
  const read = async () => { order.push('read'); return blob() }
  expect(await saveFile('r1a.png', read)).toBe(true)
  expect(picker).toHaveBeenCalledWith({ suggestedName: 'r1a.png' })
  expect(order).toEqual(['picked', 'read', 'closed'])
  expect(new Uint8Array(await written[0]!.arrayBuffer())).toEqual(bytes)

  picker.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
  order.length = 0
  expect(await saveFile('r1a.png', read)).toBe(false)
  expect(order).toEqual([])
})

it('in a browser without a save picker, downloads it', async () => {
  window.superego = { web: true } as SuperegoBridge
  const clicked: { href: string; download: string }[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push({ href: this.href, download: this.download }) })
  expect(await saveFile('r1a.png', async () => blob())).toBe(true)
  expect(clicked).toHaveLength(1)
  expect(clicked[0]!.download).toBe('r1a.png')
  expect(clicked[0]!.href).toMatch(/^blob:/)
})
