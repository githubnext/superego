// Where a server says it's listening: the first local web address in its output, as the Browser opens it.
import { expect, it } from 'vitest'
import { serverUrl } from '../src/server-url.ts'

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
