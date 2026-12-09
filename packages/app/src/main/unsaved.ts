// Files edited in a window and not yet saved (auto-save off: renderer/unsaved-files.tsx), as each window says
// (`app.unsaved`): asked about before they'd go with the window, as it closes or the app quits, restarts or updates.
// Save has each window save its own (`app.saveUnsaved`); one that can't keeps it, and nothing goes.
import { dialog, type BaseWindow } from 'electron'

/** A window, as far as what it holds unsaved goes (app-windows.ts's AppWindow). */
export type UnsavedHolder = {
  /** Its files with edits not yet saved, as it last said. */
  unsaved: string[]
  /** The user said it may go as it is (saved, or Don't save): not asked about again. */
  leaving: boolean
  /** Have it save them all: whether it did. */
  saveUnsaved(): Promise<boolean>
}

export type UnsavedChoice = 'save' | 'discard' | 'cancel'

/** `ask`: the question, about `files` (of these windows). */
export function createUnsavedGuard<W extends UnsavedHolder>(ask: (files: string[], of: W[]) => Promise<UnsavedChoice>) {
  let asking: Promise<boolean> | undefined
  /** Those of `of` holding edits not yet saved that they haven't been said may go. */
  const holding = (of: W[]) => of.filter((w) => w.unsaved.length > 0 && !w.leaving)
  return {
    /** Whether any of `of` holds edits not yet saved that it hasn't been said may go. */
    holds: (of: W[]) => holding(of).length > 0,
    /**
     * Whether `of` may go: what they hold not yet saved asked about first (Save, Don't save, Cancel), and saved if the
     * user says. Asked again meanwhile, the question already asked answers.
     */
    leave(of: W[]): Promise<boolean> {
      const held = holding(of)
      if (!held.length) return Promise.resolve(true)
      asking ??= (async () => {
        const choice = await ask(held.flatMap((w) => w.unsaved), held)
        if (choice === 'cancel') return false
        if (choice === 'save') {
          const saved = await Promise.all(held.map((w) => w.saveUnsaved()))
          if (!saved.every(Boolean)) return false
        }
        for (const w of held) w.leaving = true
        return true
      })().finally(() => { asking = undefined })
      return asking
    },
  }
}

const name = (path: string) => path.split('/').at(-1) ?? path

/** The system's question, over `parent` when there's one. Headless (tests), there's no one to ask: they go unsaved. */
export async function askUnsaved(files: string[], { parent, headless }: { parent?: BaseWindow | undefined; headless: boolean }): Promise<UnsavedChoice> {
  if (headless) {
    console.error(`Unsaved, gone with the window (headless, no one to ask): ${files.join(', ')}`)
    return 'discard'
  }
  const options = {
    type: 'warning' as const,
    message: files.length === 1 ? `Save changes to “${name(files[0]!)}”?` : `Save changes to ${files.length} files?`,
    detail: files.length === 1 ? 'Your changes are lost if you don\'t save them.' : `${files.join('\n')}\n\nYour changes are lost if you don't save them.`,
    buttons: ['Save', 'Don’t Save', 'Cancel'],
    defaultId: 0, cancelId: 2, noLink: true,
  }
  const { response } = parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
  return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel'
}
