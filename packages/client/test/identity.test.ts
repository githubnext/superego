import { describe, expect, it } from 'vitest'
import type { Hello } from '@superegotools/protocol'
import { checkIdentity, checkNotSelf } from '../src/identity.ts'

const hello = (id: string): Hello => ({ version: 2, features: [], methods: [], extensions: [], api: '2.1.0', client: 'c1', machine: { id, hostname: `host-${id}`, platform: 'linux', pid: 1, dataDir: '/', build: 'b', keepsRunning: { service: null, afterLogout: null } } })

describe('checkIdentity', () => {
  it('accepts the first machine at a route, and the same one later', () => {
    expect(() => checkIdentity(hello('a'), { target: 'box' }, [])).not.toThrow()
    expect(() => checkIdentity(hello('a'), { target: 'box', expected: 'a' }, [])).not.toThrow()
  })

  it('refuses a different machine answering at a known route', () => {
    expect(() => checkIdentity(hello('b'), { target: 'box', expected: 'a' }, [])).toThrow(expect.objectContaining({ kind: 'wrong_machine', message: expect.stringContaining('host-b') }))
  })

  it('refuses a machine that is already connected another way', () => {
    expect(() => checkIdentity(hello('a'), { target: 'localhost' }, [{ label: 'This computer', id: 'a' }]))
      .toThrow(expect.objectContaining({ kind: 'duplicate_machine', message: expect.stringContaining('This computer') }))
  })
})

describe('checkNotSelf', () => {
  it("refuses this machine itself, and says a machine with this one's id has a data folder copied from here", () => {
    expect(() => checkNotSelf(hello('b'), { id: 'a', hostname: 'host-a' }, 'box')).not.toThrow()
    expect(() => checkNotSelf(hello('a'), { id: 'a', hostname: 'host-a' }, 'localhost'))
      .toThrow(expect.objectContaining({ kind: 'duplicate_machine', message: "localhost reaches this machine itself, which doesn't link to itself" }))
    expect(() => checkNotSelf(hello('a'), { id: 'a', hostname: 'studio' }, 'box')).toThrow(expect.objectContaining({
      kind: 'duplicate_machine', message: "box (host-a) has this machine's own id: its Superego data folder was copied from this one",
      hint: 'On host-a, delete machine-id in its data folder and restart its daemon: it makes one of its own',
    }))
  })
})
