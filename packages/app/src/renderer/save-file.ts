// Saving a file the window has (a canvas frame's picture) to this computer, where the user picks.
import { APP } from '../shared/app-settings.ts'

type SavePicker = (options: { suggestedName: string }) =>
  Promise<{ createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }> }>

/** `bytes` as base64, as the bridge carries them. */
async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer()) as Uint8Array & { toBase64?(): string }
  if (bytes.toBase64) return bytes.toBase64()
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

/**
 * `read`'s file saved where the user picks, `name` suggested: false if they cancel. On the desktop, read (from whichever
 * machine has it) and then saved by the app's own save dialog. In a browser, its save picker asked first, while the
 * click still counts, then read and written; a browser without one (Safari, Firefox, plain http) downloads it as `name`.
 */
export async function saveFile(name: string, read: () => Promise<Blob>): Promise<boolean> {
  if (!window.superego.web) return await window.superego.call(APP, 'app.saveFile', { name, data: await base64(await read()) }) !== null
  const picker = (window as { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  if (!picker) {
    const url = URL.createObjectURL(await read())
    const a = Object.assign(document.createElement('a'), { href: url, download: name })
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
    return true
  }
  let file
  try {
    file = await picker.call(window, { suggestedName: name })
  } catch (error) {
    if ((error as Error).name === 'AbortError') return false
    throw error
  }
  const data = await read()
  const out = await file.createWritable()
  await out.write(data)
  await out.close()
  return true
}
