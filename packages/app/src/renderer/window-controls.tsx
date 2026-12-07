// The window's frame where the system draws its buttons over the title bar (main/app-windows.ts's `overlay` chrome:
// Linux, Windows): their symbols in the bar's colours, and the app menu, which has no menu bar there, behind a button
// at the bar's start, where macOS has its traffic lights.
import { useEffect } from 'react'
import { IconButton, ListIcon } from '@superego/ui'
import { APP } from '../shared/app-settings.ts'
import { watchTheme } from './appearance.ts'

/** Whether the system draws the window's buttons over the title bar: the window says so in the page's address. */
export const overlay = typeof location !== 'undefined' && new URLSearchParams(location.search).get('chrome') === 'overlay'

/** A colour as #rrggbb, whatever CSS gave it as (rgb(), oklch(), color-mix()…): what the system's buttons take. */
function hex(color: string): string | undefined {
  const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  if (!context) return undefined
  context.fillStyle = color
  context.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`
}

/** The system's buttons drawn in the title bar's text colour, followed as the theme changes. */
export function useWindowControls(bar: HTMLElement | null) {
  useEffect(() => {
    if (!overlay || !bar) return
    let sent = ''
    const send = () => {
      const symbolColor = hex(getComputedStyle(bar).color)
      if (!symbolColor || symbolColor === sent) return
      sent = symbolColor
      window.superego.call(APP, 'app.titleBar', { symbolColor }).catch((error: unknown) => console.error('The window\'s buttons\' colour:', error))
    }
    send()
    return watchTheme(send)
  }, [bar])
}

/** The app menu (File, Edit, View, Window), as the system draws it, under the button. */
export function AppMenuButton() {
  return (
    <IconButton label="Menu" className="app__menu-button" onClick={(event) => {
      const { left, bottom } = event.currentTarget.getBoundingClientRect()
      window.superego.call(APP, 'app.menu', { x: left, y: bottom + 4 }).catch((error: unknown) => console.error('The app menu:', error))
    }}>
      <ListIcon size={16} aria-hidden />
    </IconButton>
  )
}
