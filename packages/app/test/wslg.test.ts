// Under WSLg, Windows' desktop read from Windows: told apart from other Linux, its display scale and dark mode read from
// what reg.exe prints, and links handed to Windows as they are; GTK's scale and Windows' fonts given to the app alone
// (and taken back from what it starts); notifications as Windows toasts.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  fontconfigXml, gdkScale, linkWindowsFonts, powershell, powershellError, readWslgStart, SCALE_QUERY, SYSTEM_FONTCONFIG, THEME_QUERY, TOAST_SCRIPT, toastEvent, toastXml,
  underWslg, userEnv, wantedFonts, windowsOpen, windowsScale, windowsTheme, wslgEnv, type WslgStart,
} from '../src/main/wslg.ts'
import { onWindowsDrive } from '../src/shared/wslg.ts'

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

describe('gdkScale', () => {
  it("gives GTK's file dialog the display scale: whole steps to every widget, the rest to its text", () => {
    expect(gdkScale(1.5)).toEqual({ GDK_DPI_SCALE: '1.5' })
    expect(gdkScale(1.25)).toEqual({ GDK_DPI_SCALE: '1.25' })
    expect(gdkScale(2)).toEqual({ GDK_SCALE: '2' })
    expect(gdkScale(2.5)).toEqual({ GDK_SCALE: '2', GDK_DPI_SCALE: '1.25' })
    expect(gdkScale(1.75)).toEqual({ GDK_DPI_SCALE: '1.75' })
  })

  it('is nothing at 100%, or with no scale read', () => {
    expect(gdkScale(1)).toEqual({})
    expect(gdkScale(undefined)).toEqual({})
  })
})

describe('wslgEnv', () => {
  it('wants the fontconfig file and GTK scale, so the app starts again with them', () => {
    expect(wslgEnv({}, { scale: 1.5, fontconfig: '/d/app/windows-fonts.conf' })).toEqual({ FONTCONFIG_FILE: '/d/app/windows-fonts.conf', GDK_DPI_SCALE: '1.5' })
  })

  it('wants nothing when it has it all, or wants none: it needn\'t start again', () => {
    expect(wslgEnv({ FONTCONFIG_FILE: '/f.conf', GDK_DPI_SCALE: '1.5' }, { scale: 1.5, fontconfig: '/f.conf' })).toEqual({})
    expect(wslgEnv({}, {})).toEqual({})
    expect(wslgEnv({}, { scale: 1 })).toEqual({})
  })

  it('wants it all again when anything differs', () => {
    expect(wslgEnv({ FONTCONFIG_FILE: '/f.conf' }, { scale: 2, fontconfig: '/f.conf' })).toEqual({ FONTCONFIG_FILE: '/f.conf', GDK_SCALE: '2' })
  })
})

describe('userEnv', () => {
  const marker = 'SUPEREGO_WSLG'
  it("gives what the app starts the user's own values back, and drops the note", () => {
    const start: WslgStart = { user: { GDK_SCALE: '3' }, scale: 1.5, problems: [] }
    const env = { PATH: '/bin', FONTCONFIG_FILE: '/app/windows-fonts.conf', GDK_SCALE: '1', GDK_DPI_SCALE: '1.5', [marker]: JSON.stringify(start) }
    expect(userEnv(env, marker)).toEqual({ PATH: '/bin', GDK_SCALE: '3' })
    // Its own is untouched: GTK reads it later.
    expect(env.GDK_DPI_SCALE).toBe('1.5')
  })

  it('is the environment as it is where the app never started again', () => {
    const env = { PATH: '/bin', GDK_SCALE: '2' }
    expect(userEnv(env, marker)).toBe(env)
    expect(userEnv({ ...env, [marker]: 'garbled' }, marker)).toEqual({ ...env, [marker]: 'garbled' })
  })
})

describe('readWslgStart', () => {
  it('reads the note, and nothing from garbage', () => {
    expect(readWslgStart(JSON.stringify({ user: {}, problems: ['x'] }))).toEqual({ user: {}, problems: ['x'] })
    expect(readWslgStart(undefined)).toBeUndefined()
    expect(readWslgStart('{')).toBeUndefined()
    expect(readWslgStart('{"user":{}}')).toBeUndefined()
  })
})

describe('Windows fonts', () => {
  const windowsFiles = ['arial.ttf', 'segoeui.ttf', 'segoeuib.ttf', 'seguisb.ttf', 'seguiemj.ttf', 'seguisym.ttf', 'CascadiaMono.ttf', 'consola.ttf', 'consolab.ttf', 'times.ttf', 'SegoeIcons.ttf', 'segoeui.txt']

  it('takes Segoe UI (every weight, its Emoji and Symbol), Cascadia and Consolas, and nothing else', () => {
    expect(wantedFonts(windowsFiles)).toEqual(['CascadiaMono.ttf', 'consola.ttf', 'consolab.ttf', 'segoeui.ttf', 'segoeuib.ttf', 'seguiemj.ttf', 'seguisb.ttf', 'seguisym.ttf'])
  })

  it('puts them first for the generic names alone, before the system config, its cache its own', () => {
    const xml = fontconfigXml({ fonts: '/d/app/windows-fonts', cache: '/d/app/fontconfig-cache', include: '/etc/fonts/fonts.conf' })
    expect(xml).toContain('<cachedir>/d/app/fontconfig-cache</cachedir>')
    expect(xml).toContain('<dir>/d/app/windows-fonts</dir>')
    expect(xml).toMatch(/<test qual="first" name="family" compare="eq"><string>sans-serif<\/string><\/test>\s*<edit name="family" mode="prepend" binding="same"><string>Segoe UI<\/string><\/edit>/)
    expect(xml).toMatch(/<string>monospace<\/string><\/test>\s*<edit[^>]*><string>Cascadia Mono<\/string><string>Consolas<\/string><\/edit>/)
    expect(xml.indexOf('<include')).toBeGreaterThan(xml.lastIndexOf('</match>'))
    expect(xml).toContain('<include ignore_missing="yes">/etc/fonts/fonts.conf</include>')
  })

  it('escapes the paths it writes', () => {
    expect(fontconfigXml({ fonts: '/a&b', cache: '/c<d', include: '/e' })).toContain('<dir>/a&amp;b</dir>')
  })

  describe('linkWindowsFonts', () => {
    let root: string
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'wslg-fonts-')) })
    afterEach(() => rmSync(root, { recursive: true, force: true }))
    const windows = () => {
      const dir = join(root, 'Windows', 'Fonts')
      mkdirSync(dir, { recursive: true })
      for (const file of windowsFiles) writeFileSync(join(dir, file), file)
      return dir
    }

    it('links the fonts it wants, writes its config including the one given, and returns it', () => {
      const windowsFonts = windows()
      const config = linkWindowsFonts({ dir: join(root, 'app'), include: '/etc/fonts/fonts.conf', windowsFonts })
      expect(config).toBe(join(root, 'app', 'windows-fonts.conf'))
      expect(readdirSync(join(root, 'app', 'windows-fonts')).sort()).toEqual(wantedFonts(windowsFiles))
      expect(readlinkSync(join(root, 'app', 'windows-fonts', 'segoeui.ttf'))).toBe(join(windowsFonts, 'segoeui.ttf'))
      expect(readFileSync(config, 'utf8')).toContain('<include ignore_missing="yes">/etc/fonts/fonts.conf</include>')
    })

    it("leaves what's there as it is when nothing changed, and follows what did", () => {
      const windowsFonts = windows()
      const dir = join(root, 'app')
      linkWindowsFonts({ dir, include: '/etc/fonts/fonts.conf', windowsFonts })
      const linked = lstatSync(join(dir, 'windows-fonts', 'segoeui.ttf')).ino
      const written = statSync(join(dir, 'windows-fonts.conf')).mtimeMs
      rmSync(join(windowsFonts, 'consolab.ttf'))
      writeFileSync(join(dir, 'windows-fonts', 'stray.ttf'), '')
      linkWindowsFonts({ dir, include: '/etc/fonts/fonts.conf', windowsFonts })
      expect(lstatSync(join(dir, 'windows-fonts', 'segoeui.ttf')).ino).toBe(linked)
      expect(statSync(join(dir, 'windows-fonts.conf')).mtimeMs).toBe(written)
      expect(readdirSync(join(dir, 'windows-fonts'))).not.toContain('consolab.ttf')
      expect(readdirSync(join(dir, 'windows-fonts'))).not.toContain('stray.ttf')
    })

    it('never includes itself: its own config as the one to include is the system\'s', () => {
      const dir = join(root, 'app')
      const config = linkWindowsFonts({ dir, include: join(dir, 'windows-fonts.conf'), windowsFonts: windows() })
      expect(readFileSync(config, 'utf8')).toContain(`<include ignore_missing="yes">${SYSTEM_FONTCONFIG}</include>`)
    })

    it("says why when Windows' fonts aren't there, or have no Segoe UI", () => {
      expect(() => linkWindowsFonts({ dir: join(root, 'app'), include: '/e', windowsFonts: join(root, 'nowhere') })).toThrow(/Couldn't read .*nowhere/)
      const empty = join(root, 'empty')
      mkdirSync(empty)
      writeFileSync(join(empty, 'consola.ttf'), '')
      expect(() => linkWindowsFonts({ dir: join(root, 'app'), include: '/e', windowsFonts: empty })).toThrow(/no Segoe UI/)
    })
  })
})

describe('toasts', () => {
  it('shows the title, the line under it and the text, escaped', () => {
    expect(toastXml({ title: 'Fix <login>', subtitle: 'workbox', body: 'Done & dusted' })).toBe(
      '<toast activationType="foreground"><visual><binding template="ToastGeneric"><text>Fix &lt;login&gt;</text><text>workbox</text><text>Done &amp; dusted</text></binding></visual></toast>')
    expect(toastXml({ title: 'T', body: '' })).toContain('<binding template="ToastGeneric"><text>T</text></binding>')
  })

  it("reads what the toast script says, and nothing of what it doesn't", () => {
    expect(toastEvent('ready\r')).toEqual({ kind: 'ready' })
    expect(toastEvent('clicked 3')).toEqual({ kind: 'clicked', id: '3' })
    expect(toastEvent('closed 4')).toEqual({ kind: 'closed', id: '4' })
    expect(toastEvent('failed 5 The notification platform is unavailable.')).toEqual({ kind: 'failed', id: '5', why: 'The notification platform is unavailable.' })
    expect(toastEvent('failed 6')).toEqual({ kind: 'failed', id: '6', why: 'Windows didn\'t show it' })
    expect(toastEvent('error Access denied')).toEqual({ kind: 'error', why: 'Access denied' })
    expect(toastEvent('clicked')).toBeUndefined()
    expect(toastEvent('WARNING: something')).toBeUndefined()
  })

  it('runs Windows PowerShell with the script whole, encoded, no profile', () => {
    const { program, args } = powershell('Say "héllo"')
    expect(program).toBe('powershell.exe')
    expect(args.slice(0, -1)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
    expect(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')).toBe('Say "héllo"')
  })

  it("registers the app's identity, and says what becomes of each toast", () => {
    expect(TOAST_SCRIPT).toContain('HKCU:\\Software\\Classes\\AppUserModelId\\')
    expect(TOAST_SCRIPT).toContain('CreateToastNotifier($setup.id)')
    for (const said of ["Say 'ready'", '"clicked " + id', '"closed " + id', '"failed " + id', "Say ('failed '", "Say ('error '"]) expect(TOAST_SCRIPT).toContain(said)
  })
})

describe('onWindowsDrive', () => {
  it('is a folder on a Windows drive as WSL mounts them', () => {
    for (const path of ['/mnt/c', '/mnt/c/', '/mnt/c/Users/me/code', '/mnt/D/work', ' /mnt/e/x ']) expect(onWindowsDrive(path)).toBe(true)
  })

  it("is no Linux folder, nor WSLg's own mounts", () => {
    for (const path of ['/home/me/code', '~/code', '/mnt/wslg', '/mnt/wsl/x', '/mnt', '/mnt/cd', 'mnt/c/x']) expect(onWindowsDrive(path)).toBe(false)
  })
})

describe('powershellError', () => {
  it('is the last line PowerShell printed', () => {
    expect(powershellError('something\r\nThe term is not recognized\r\n')).toBe('The term is not recognized')
    expect(powershellError('')).toBeUndefined()
  })

  it("is the errors in the CLIXML it prints instead, and none from progress records", () => {
    const progress = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj></Objs>'
    expect(powershellError(progress)).toBeUndefined()
    const error = '#< CLIXML\r\n<Objs Version="1.1.0.1"><S S="Error">Cannot find type &quot;Windows.UI&quot;._x000D__x000A_</S><S S="Error">At line:1 char:1_x000D__x000A_</S></Objs>'
    expect(powershellError(error)).toBe('Cannot find type "Windows.UI". At line:1 char:1')
  })
})
