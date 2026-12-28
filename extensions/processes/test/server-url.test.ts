// Where a server says it's listening: the first local web address in its output, as the Browser opens it.
import { expect, it } from 'vitest'
import { localUrl, serverUrls } from '../src/server-url.ts'

const serverUrl = (text: string) => serverUrls(text)[0]

it('finds the address a dev server prints, on this machine or its network', () => {
  expect(serverUrl('  VITE v6.0.0  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.20:5173/')).toBe('http://localhost:5173/')
  expect(serverUrl('   ▲ Next.js 15\n   - Local:        http://localhost:3000')).toBe('http://localhost:3000/')
  expect(serverUrl('* Listening on http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000/')
  expect(serverUrl('Server running at http://0.0.0.0:8080/app.')).toBe('http://localhost:8080/app')
  expect(serverUrl('Serving on http://[::1]:4000')).toBe('http://[::1]:4000/')
  expect(serverUrl('on https://10.0.0.5:8443/admin, too')).toBe('https://10.0.0.5:8443/admin')
  expect(serverUrl('LAN http://172.20.1.1:5000')).toBe('http://172.20.1.1:5000/')
})

it('leaves out a site it merely mentions, and text that only looks like an address', () => {
  expect(serverUrl('Docs at https://vitejs.dev/config and http://8.8.8.8:53')).toBeUndefined()
  expect(serverUrl('http://172.32.0.1:80 http://999.1.1.1:80')).toBeUndefined()
  expect(serverUrl('no address here')).toBeUndefined()
  expect(serverUrl('see https://example.com then http://localhost:4321/')).toBe('http://localhost:4321/')
})

it('keeps each server printed once, in order, a server’s own request log adding nothing', () => {
  const vite = serverUrls('Local: http://localhost:5173/\nLocal: http://localhost:5173/app')
  expect(vite).toEqual(['http://localhost:5173/'])
  const both = serverUrls('Server running on [http://127.0.0.1:8000].\nGET http://127.0.0.1:8000/litters?page=2', vite)
  expect(both).toEqual(['http://localhost:5173/', 'http://127.0.0.1:8000/'])
  const many = Array.from({ length: 50 }, (_, i) => `http://localhost:${4000 + i}`).join('\n')
  expect(serverUrls(many)).toHaveLength(20)
})

it('takes an address given only when it’s on this machine or its network', () => {
  expect(localUrl('http://localhost:8000')).toBe('http://localhost:8000/')
  expect(localUrl('http://0.0.0.0:8000/app')).toBe('http://localhost:8000/app')
  for (const other of ['https://example.com', 'http://localhost@example.com', 'file:///etc/passwd', 'ftp://localhost', 'localhost:8000', '']) expect(localUrl(other)).toBeUndefined()
})
