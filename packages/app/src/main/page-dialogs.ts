// A pane's page's dialogs, drawn by its pane (shared/bridge.ts's `PageDialog`), one at a time: the page asks
// (preload/page.ts, waiting on the answer), the pane shows the first, and the user there, or the agent driving the page
// (main/pages.ts), answers it. One the page asks of a frame elsewhere waits its turn. What's left unanswered as the page
// goes (it went elsewhere, crashed, its pane closed) is answered no, so the page never waits on it for ever.
import type { PageDialog, PageDialogAnswer } from '../shared/bridge.ts'

/** How long a dialog's message may be, as the pane shows it. */
const MESSAGE_MAX = 5_000

/** A dialog waiting: what the pane shows, the address of the frame that asked (for the agent's site rule), its reply. */
type Pending = { dialog: PageDialog; url: string; reply(answer: PageDialogAnswer): void }

export type PageDialogs = ReturnType<typeof createPageDialogs>

/** `changed`: the first waiting changed (another opened in front of none, or it was answered). */
export function createPageDialogs({ changed }: { changed(): void }) {
  let ids = 0
  const queue: Pending[] = []
  return {
    /** The page asks: waiting until answered, `reply` then told the answer. */
    open(asked: Omit<PageDialog, 'id'>, url: string, reply: (answer: PageDialogAnswer) => void): PageDialog {
      const dialog: PageDialog = { ...asked, id: ++ids, message: asked.message.slice(0, MESSAGE_MAX) }
      queue.push({ dialog, url, reply })
      if (queue.length === 1) changed()
      return dialog
    },
    /** The one the pane shows now, and the address of the frame that asked it. */
    first: (): { dialog: PageDialog; url: string } | undefined => queue[0] && { dialog: queue[0].dialog, url: queue[0].url },
    /** Whether one of `type` waits (the page asking to stay, again, isn't asked twice). */
    has: (type: PageDialog['type']) => queue.some((p) => p.dialog.type === type),
    /** Answer `id`: false if it isn't waiting (answered already). A prompt's text only for a prompt answered yes. */
    answer(id: number, answer: PageDialogAnswer): boolean {
      const at = queue.findIndex((p) => p.dialog.id === id)
      if (at < 0) return false
      const [pending] = queue.splice(at, 1)
      pending!.reply({ accept: answer.accept === true, ...(pending!.dialog.type === 'prompt' && answer.accept && typeof answer.value === 'string' ? { value: answer.value } : {}) })
      if (at === 0) changed()
      return true
    },
    /** The page went: every one waiting answered no. */
    clear() {
      if (!queue.length) return
      for (const pending of queue.splice(0)) pending.reply({ accept: false })
      changed()
    },
  }
}
