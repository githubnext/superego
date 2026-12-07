// An error crossing the wire: its kind, hint and data (what the caller may act on) arrive as thrown.
import { expect, it } from 'vitest'
import { RpcError, RpcPeer } from '../src/index.ts'

it('carries an error\'s kind, hint and data to the caller', async () => {
  // Two peers wired to each other, each line handed over a turn later, as a socket would.
  let b!: RpcPeer
  const a = new RpcPeer((line) => { setTimeout(() => b.receive(line.trimEnd())) })
  b = new RpcPeer((line) => { setTimeout(() => a.receive(line.trimEnd())) })
  b.handle('ask', () => { throw new RpcError('site_not_allowed', 'Not github.com yet.', { hint: 'Ask the user.', data: { site: 'github.com' } }) })
  b.handle('plain', () => { throw new RpcError('nope', 'No.') })
  const caught = await a.call('ask', {}).catch((error: unknown) => error)
  expect(caught).toBeInstanceOf(RpcError)
  expect(caught).toMatchObject({ kind: 'site_not_allowed', message: 'Not github.com yet.', hint: 'Ask the user.', data: { site: 'github.com' } })
  const plain = await a.call('plain', {}).catch((error: unknown) => error) as RpcError
  expect(plain.kind).toBe('nope')
  expect(plain.data).toBeUndefined()
})

it('writes a pre-serialized notification line directly with notifyRaw and ignores it once closed', () => {
  const sent: string[] = []
  const peer = new RpcPeer((line) => { sent.push(line) })
  const received: unknown[] = []
  const receiver = new RpcPeer(() => {})
  receiver.on('threads.changed', (params) => received.push(params))

  const line = `${JSON.stringify({ jsonrpc: '2.0', method: 'threads.changed', params: { sub: 's1', value: [{ id: '1' }] } })}\n`
  peer.notifyRaw(line)
  expect(sent).toEqual([line])
  receiver.receive(sent[0]!.trimEnd())
  expect(received).toEqual([{ sub: 's1', value: [{ id: '1' }] }])

  peer.close()
  peer.notifyRaw(line)
  expect(sent).toHaveLength(1)
})
