// `superego extensions` as it reads: each profile's load, with what's wrong with one that loads anyway.
import { expect, it } from 'vitest'
import { formatReport } from '../src/inspect.ts'

it("says a loaded profile's problems under it: a UI file it lists that the window won't load", () => {
  const text = formatReport({
    api: '5.0.0', extensions: [],
    profiles: [
      { name: 'chief', scope: 'user', dir: '/p/chief', state: 'loaded', problems: ["ui: ../default/run/ui.tsx is outside its folder"] },
      { name: 'other', scope: 'user', dir: '/p/other', state: 'failed', error: 'broke' },
    ],
  }, 'local', 'superego')
  expect(text).toContain('Profiles\nuser:chief: loaded  (/p/chief)\n  problem: ui: ../default/run/ui.tsx is outside its folder\nuser:other: failed: broke  (/p/other)\n')
})
