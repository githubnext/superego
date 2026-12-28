// `ui.type` in plain vitest, in Node: React loaded without a DOM there and can't hear it, which the test is told at once
// rather than by a field that's sometimes empty.
import { expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread } from '../src/testing.ts'

it("refuses to type where React can't hear it", async () => {
  const ui = await mountUi({ window: true, machines: [fakeMachine({ threads: [testThread({ id: 't1' })] })], select: { thread: 't1' } })
  try {
    await expect(ui.type('.composer textarea', 'Hello')).rejects.toThrow("React loaded without a DOM, so it can't hear typing")
  } finally { await ui.unmount() }
})
