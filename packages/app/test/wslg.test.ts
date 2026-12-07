// Under WSLg, Windows' desktop read from Windows: told apart from other Linux, its display scale and dark mode read from
// what reg.exe prints, and links handed to Windows as they are.
import { describe, expect, it } from 'vitest'
import { SCALE_QUERY, THEME_QUERY, underWslg, windowsOpen, windowsScale, windowsTheme } from '../src/main/wslg.ts'

/** What `reg.exe query <key> /v <name>` prints for a DWORD. */
const reg = (name: string, value: string) => `\r\nHKEY_CURRENT_USER\\Some\\Key\r\n    ${name}    REG_DWORD    ${value}\r\n\r\n`

describe('underWslg', () => {
  it('is a WSL distribution with WSLg mounted', () => {
    expect(underWslg({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, exists: (path) => path === '/mnt/wslg' })).toBe(true)
  })

  it('is not Linux elsewhere, nor WSL without WSLg (WSL 1, or WSLg turned off)', () => {
    expect(underWslg({ env: {}, exists: () => true })).toBe(false)
    expect(underWslg({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, exists: () => false })).toBe(false)
  })
})

describe('windowsScale', () => {
  it('is the scale Windows applied, from its DPI: 150% and 125%', () => {
    expect(windowsScale(reg('AppliedDPI', '0x90'))).toBe(1.5)
    expect(windowsScale(reg('AppliedDPI', '0x78'))).toBe(1.25)
    expect(windowsScale(reg('AppliedDPI', '0xc0'))).toBe(2)
  })

  it('is none at 100%', () => {
    expect(windowsScale(reg('AppliedDPI', '0x60'))).toBeUndefined()
  })

  it("says so when reg.exe answers what it can't read", () => {
    expect(() => windowsScale('ERROR: The system was unable to find the specified registry key or value.')).toThrow(/AppliedDPI: reg.exe said/)
  })

  it('asks for the value Windows applied at sign-in', () => {
    expect(SCALE_QUERY).toEqual(['query', 'HKCU\\Control Panel\\Desktop\\WindowMetrics', '/v', 'AppliedDPI'])
  })
})

describe('windowsTheme', () => {
  it("is Windows' app mode: light at 1, dark at 0", () => {
    expect(windowsTheme(reg('AppsUseLightTheme', '0x1'))).toBe('light')
    expect(windowsTheme(reg('AppsUseLightTheme', '0x0'))).toBe('dark')
  })

  it('asks for the app mode, not the taskbar\'s', () => {
    expect(THEME_QUERY).toEqual(['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'])
  })
})

describe('windowsOpen', () => {
  it("hands the URL to Windows' URL handler as one argument, whatever it holds: no shell reads it", () => {
    const url = 'https://example.com/a?b=1&c="d"^e%20f'
    expect(windowsOpen(url)).toEqual({ program: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] })
  })
})
