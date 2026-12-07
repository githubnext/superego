// A Linux app on a Windows desktop through WSLg (WSL's Wayland and X11 server, its windows remoted to the Windows
// desktop) gets little of the desktop it's on: WSLg passes on neither Windows' display scale nor its dark mode, and
// there's no browser in the distro for links. So under WSLg the app asks Windows itself (its registry, through WSL's
// interop: `reg.exe`, a few tens of milliseconds) and hands links to it. This is the logic; wslg-host.ts wires it.
//
// The scale: WSLg's compositor gives windows a scale of 1 whatever Windows' (Settings → Display → Scale), so on a 4K
// screen at 150% the app showed at two-thirds the size of the Windows apps beside it. WSLg's own HiDPI setting
// (`WESTON_RDP_HI_DPI_SCALING` in .wslgconfig) only magnifies the window's pixels, blurred. So the app draws at Windows'
// scale itself (Chromium's `--force-device-scale-factor`), sharp. It's the scale Windows applied as the user signed in
// (`AppliedDPI`, the main screen's): one for every screen, as X11 has, so on a second screen at another scale the app
// keeps the main one's.

/** What asking Windows needs: the environment, whether a path is there, and running a Windows program. */
export type WslgIO = {
  env: NodeJS.ProcessEnv
  exists: (path: string) => boolean
}

/** Whether this is a Linux app under WSLg: in a WSL distribution (it names it) with WSLg's mount. */
export const underWslg = ({ env, exists }: WslgIO) => Boolean(env.WSL_DISTRO_NAME) && exists('/mnt/wslg')

/** The program that reads Windows' registry, and its arguments for one value. */
export const REG = 'reg.exe'
const query = (key: string, value: string) => ['query', key, '/v', value]
/** The display scale Windows applied at sign-in, in DPI (96 is 100%). */
export const SCALE_QUERY = query('HKCU\\Control Panel\\Desktop\\WindowMetrics', 'AppliedDPI')
/** Whether apps are light (1) or dark (0): Settings → Personalization → Colors → "Choose your app mode". */
export const THEME_QUERY = query('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', 'AppsUseLightTheme')

/** A DWORD value from what `reg.exe query … /v <name>` printed. Throws when it isn't there. */
function dword(out: string, name: string): number {
  const hex = new RegExp(`${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, 'i').exec(out)?.[1]
  if (!hex) throw new Error(`Windows' ${name}: reg.exe said ${JSON.stringify(out.trim())}`)
  return parseInt(hex, 16)
}

/** The scale to draw at (1.5 for Windows at 150%) from `SCALE_QUERY`'s answer, or undefined at 100%. */
export function windowsScale(out: string): number | undefined {
  const scale = dword(out, 'AppliedDPI') / 96
  return scale > 1 ? scale : undefined
}

/** Windows' app mode from `THEME_QUERY`'s answer. */
export const windowsTheme = (out: string): 'light' | 'dark' => dword(out, 'AppsUseLightTheme') ? 'light' : 'dark'

/**
 * How Windows opens `url` in the user's browser (or mail app): the URL handler `explorer` uses, given the URL as one
 * argument. No shell reads it, so `&`, `^` and quotes in it are only text (`cmd /c start` would read them).
 */
export const windowsOpen = (url: string) => ({ program: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] })
