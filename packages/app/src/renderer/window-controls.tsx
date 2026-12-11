// The window's frame where the system draws its buttons over the title bar (main/app-windows.ts's `overlay` chrome:
// Linux, Windows): their symbols in the bar's colours, and the app menu, which has no menu bar there, behind a button
// at the bar's start, where macOS has its traffic lights.
import { useEffect, type MouseEvent } from 'react'
import { Button, DotsThreeIcon, IconButton, ListIcon } from '@superegotools/ui'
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

/**
 * The system's buttons on the bar the window shows (the narrow layout's is taller): the overlay's in the title bar's
 * text colour and as tall as it, macOS's on its middle; followed as the theme, the bar (`bar`: which one shows) and the
 * page's zoom change.
 */
export function useWindowControls(app: HTMLElement | null, bar: 'titlebar' | 'mobilebar') {
  useEffect(() => {
    if (window.superego.web || !app) return
    let sent = ''
    const send = () => {
      const symbolColor = hex(getComputedStyle(app).color)
      const height = app.querySelector(`.app__${bar}`)?.getBoundingClientRect().height
      if (!height) return
      // The zoom too: the bar's height in the window's points changes with it.
      const said = `${symbolColor} ${height} ${devicePixelRatio}`
      if (!symbolColor || said === sent) return
      sent = said
      window.superego.call(APP, 'app.titleBar', { symbolColor, height }).catch((error: unknown) => console.error('The window\'s buttons:', error))
    }
    send()
    // Zooming resizes the page.
    addEventListener('resize', send)
    const unwatch = watchTheme(send)
    return () => { removeEventListener('resize', send); unwatch() }
  }, [app, bar])
}

const openMenu = (event: MouseEvent<HTMLElement>) => {
  const { left, bottom } = event.currentTarget.getBoundingClientRect()
  window.superego.call(APP, 'app.menu', { x: left, y: bottom + 4 }).catch((error: unknown) => console.error('The app menu:', error))
}

/**
 * The app menu (File, Edit, View, Window), as the system draws it, under the button. In the narrow layout's bar, one of
 * its round buttons at the end, before the system's: ··· there, as ≡ is the drawer's.
 */
export function AppMenuButton({ narrow = false }: { narrow?: boolean }) {
  if (narrow) return <Button className="app__barbutton app__menu-button--bar" aria-label="Menu" onClick={openMenu}><DotsThreeIcon size={20} weight="bold" aria-hidden /></Button>
  return <IconButton label="Menu" className="app__menu-button" onClick={openMenu}><ListIcon size={16} aria-hidden /></IconButton>
}
