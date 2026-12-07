import { describe, expect, it } from 'vitest'
import { shellEnv } from '../../../extensions/terminal/src/daemon.ts'
import { processEnv } from '../../../extensions/processes/src/spawn.ts'
import { agyEnv } from '../../../extensions/antigravity-agent/src/agy.ts'
import { claudeEnv } from '../../../extensions/claude-agent/src/claude.ts'
import { isOwnVariable, OWN_VARIABLES, withoutOwnVariables } from '../src/own-env.ts'

/** The app's and the daemon's own variables as an AppImage's daemon has them, beside the user's. */
const DAEMON = {
  HOME: '/home/me', PATH: '/usr/bin', NO_AT_BRIDGE_X: 'theirs',
  ELECTRON_RUN_AS_NODE: '1', ELECTRON_RENDERER_URL: 'http://localhost:5173', ELECTRON_NO_ATTACH_CONSOLE: '1',
  CHROME_DESKTOP: 'com.githubnext.superego.desktop', NO_AT_BRIDGE: '1', FC_FONTATIONS: '1',
}

describe('the variables that are the daemon\'s own', () => {
  it('are Electron\'s and those Chromium sets for its process', () => {
    expect(OWN_VARIABLES.every(isOwnVariable)).toBe(true)
    expect(isOwnVariable('PATH')).toBe(false)
    expect(withoutOwnVariables({ ...DAEMON, UNSET: undefined })).toEqual({ HOME: '/home/me', PATH: '/usr/bin', NO_AT_BRIDGE_X: 'theirs' })
  })

  it('reach none of what the daemon starts for the user: terminals, processes, Claude Code, Antigravity', () => {
    for (const env of [shellEnv(DAEMON), processEnv({}, DAEMON), agyEnv(DAEMON), claudeEnv(DAEMON)]) {
      for (const key of OWN_VARIABLES) expect(env).not.toHaveProperty(key)
      expect(env).toMatchObject({ HOME: '/home/me', PATH: '/usr/bin', NO_AT_BRIDGE_X: 'theirs' })
    }
  })
})
