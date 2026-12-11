// A page's dialog (alert, confirm, prompt, or asking to stay as it's left), drawn over the page in its pane in place of
// a native one (main/web-views.ts): who asks (the frame's site), what it says, a field for a prompt's answer, and its
// answers. Return answers OK, Escape Cancel. The user answering takes the page from the agent driving it; the agent
// answers it too (browser_dialog), and it goes. Over the page it's something of the window's: the page shows as a still
// beneath it (`data-superego-overlay`), and waits, as the page's script does.
import { useEffect, useRef, useState } from 'react'
import type { PageDialog, PageDialogAnswer } from '@superegotools/app/ui'
import { Button } from '@superegotools/ui'

/** Who asks, as the sheet says it: the site's host, or the page's own address for one without (a file of the thread's). */
const asker = (origin: string) => URL.parse(origin)?.host || origin

export function PageDialogSheet({ dialog, answer }: { dialog: PageDialog; answer(answer: PageDialogAnswer): void }) {
  const [value, setValue] = useState(dialog.value ?? '')
  const field = useRef<HTMLInputElement>(null)
  const ok = useRef<HTMLButtonElement>(null)
  const leave = dialog.type === 'beforeunload'
  const asks = dialog.type !== 'alert'
  useEffect(() => {
    // The answer's to give at once: the field, or OK, has the keyboard.
    if (dialog.type === 'prompt') { field.current?.focus(); field.current?.select() } else ok.current?.focus()
  }, [dialog.id, dialog.type])
  const yes = () => answer(dialog.type === 'prompt' ? { accept: true, value } : { accept: true })
  const no = () => answer({ accept: false })
  return (
    <div className="browser-dialog" data-superego-overlay>
      <div className="browser-dialog__sheet" role={asks ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label={leave ? 'Leave this page?' : `${asker(dialog.origin)} says`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') { event.preventDefault(); (asks ? no : yes)() }
          else if (event.key === 'Enter' && !event.shiftKey && (event.target as HTMLElement).tagName !== 'BUTTON') { event.preventDefault(); yes() }
        }}>
        <div className="browser-dialog__who">{leave ? 'Leave this page?' : `${asker(dialog.origin)} says`}</div>
        {dialog.message && <div className="browser-dialog__message superego-selectable">{dialog.message}</div>}
        {dialog.type === 'prompt' && (
          <input ref={field} className="browser-dialog__field" value={value} aria-label="Answer" onChange={(event) => setValue(event.target.value)} />
        )}
        <div className="browser-dialog__answers">
          {asks && <Button variant="ghost" onClick={no}>{leave ? 'Stay' : 'Cancel'}</Button>}
          <Button ref={ok} variant="primary" onClick={yes}>{leave ? 'Leave' : 'OK'}</Button>
        </div>
      </div>
    </div>
  )
}
