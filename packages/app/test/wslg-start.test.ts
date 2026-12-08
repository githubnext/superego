// The app starting under WSLg (outside.ts): it reads Windows' scale, and starts again in place, once, with GTK's scale
// and Windows' fonts in its environment and a note of the user's own; started again, it draws at the scale noted, says
// what failed before, and gives what it starts the user's environment back.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const switches = new Map<string, string>()
vi.mock('electron', () => ({
  app: {
    commandLine: {
      hasSwitch: (name: string) => switches.has(name),
      getSwitchValue: (name: string) => switches.get(name) ?? '',
      appendSwitch: (name: string, value: string) => switches.set(name, value),
    },
    on: () => {},
  },
  BrowserWindow: {}, dialog: {}, nativeTheme: {}, shell: {},
}))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, existsSync: (path: string) => path === '/mnt/wslg' || fs.existsSync(path) }
})
const reg = vi.fn(() => '\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\\WindowMetrics\r\n    AppliedDPI    REG_DWORD    0x90\r\n')
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), execFileSync: () => reg() }))

const app = { id: 'superego', name: 'Superego' }
const was = { ...process.env }
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let execve: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.resetModules()
  switches.clear()
  Object.defineProperty(process, 'platform', { value: 'linux' })
  process.env.WSL_DISTRO_NAME = 'Ubuntu'
  execve = vi.fn()
  Object.assign(process, { execve })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  for (const key of Object.keys(process.env)) if (!(key in was)) delete process.env[key]
  Object.assign(process.env, was)
  vi.restoreAllMocks()
})

it("starts again with GTK's scale and a note of the user's own, saying what failed (no Windows fonts here)", async () => {
  process.env.GDK_SCALE = '1'
  const { startUnderWslg } = await import('../src/main/outside.ts')
  startUnderWslg(app, '/nowhere/data')
  expect(execve).toHaveBeenCalledTimes(1)
  const [file, argv, env] = execve.mock.calls[0]!
  expect(file).toBe(process.execPath)
  expect(argv).toEqual(process.argv)
  expect(env.GDK_DPI_SCALE).toBe('1.5')
  expect(env.FONTCONFIG_FILE).toBe(was.FONTCONFIG_FILE)
  const note = JSON.parse(env.SUPEREGO_WSLG)
  expect(note.user).toEqual({ GDK_SCALE: '1' })
  expect(note.scale).toBe(1.5)
  expect(note.problems).toEqual([expect.stringMatching(/^Windows' fonts aren't used: Couldn't read \/mnt\/c\/Windows\/Fonts/)])
})

it('started again, draws at the scale noted, says what failed, never starts again, and gives the user their own back', async () => {
  process.env.GDK_DPI_SCALE = '1.5'
  process.env.SUPEREGO_WSLG = JSON.stringify({ user: {}, scale: 1.5, problems: ['Windows\' fonts aren\'t used: no'] })
  const { forUser, startUnderWslg, wslgInfo } = await import('../src/main/outside.ts')
  startUnderWslg(app, '/nowhere/data')
  expect(execve).not.toHaveBeenCalled()
  expect(reg).not.toHaveBeenCalled()
  expect(switches.get('force-device-scale-factor')).toBe('1.5')
  expect(wslgInfo()).toEqual({ problems: ['Windows\' fonts aren\'t used: no'] })
  const env = forUser(app, process.env)
  expect(env.GDK_DPI_SCALE).toBeUndefined()
  expect(env.SUPEREGO_WSLG).toBeUndefined()
})

it("keeps a scale given on the command line, and needs nothing at 100% with no Windows fonts", async () => {
  switches.set('force-device-scale-factor', '1')
  const { startUnderWslg, wslgInfo } = await import('../src/main/outside.ts')
  startUnderWslg(app, '/nowhere/data')
  expect(reg).not.toHaveBeenCalled()
  expect(execve).not.toHaveBeenCalled()
  expect(switches.get('force-device-scale-factor')).toBe('1')
  expect(wslgInfo().problems).toHaveLength(1)
})

it('says so when starting again fails, and goes on as it is', async () => {
  execve.mockImplementation(() => { throw new Error('EACCES') })
  const { startUnderWslg, wslgInfo } = await import('../src/main/outside.ts')
  startUnderWslg(app, '/nowhere/data')
  expect(switches.get('force-device-scale-factor')).toBe('1.5')
  expect(wslgInfo().problems.at(-1)).toMatch(/starting again with them failed \(EACCES\)/)
})
