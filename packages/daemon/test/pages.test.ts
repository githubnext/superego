// The daemon's side of driving a page: the one rule it keeps itself (files go into a page only from the thread's
// folder), and the user's answer about a site passed on to every app showing pages here.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { PageDrive } from '@superego/protocol'
import type { Clients } from '../src/clients.ts'
import { Pages } from '../src/pages.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** Apps here showing pages, each hearing `page.drive`. */
function apps(count = 1) {
  const heard: PageDrive[][] = Array.from({ length: count }, () => [])
  const clients = {
    offering: () => heard.map((list, i) => ({
      info: { id: `app${i}`, label: 'mac', activeAt: i },
      async call(_method: string, drive: PageDrive) {
        list.push(drive)
        return drive.op === 'attach' ? { url: 'http://localhost:5173/', title: 'Ledger' } : drive.op === 'site' ? { site: 'github.com', allowed: false } : {}
      },
    })),
  } as unknown as Clients
  return { clients, heard }
}

it('puts into a page only files in the thread\'s folder, as their real paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pages-'))
  dirs.push(root)
  const folder = join(root, 'project')
  mkdirSync(folder)
  writeFileSync(join(folder, 'report.csv'), 'a,b\n')
  writeFileSync(join(root, 'secret.txt'), 'x')
  symlinkSync(join(root, 'secret.txt'), join(folder, 'link.txt'))
  const { clients, heard } = apps()
  const pages = new Pages(clients, async () => folder)
  const session = await pages.attach({ thread: 't1', pane: 'p1' })
  await session.send('DOM.setFileInputFiles', { files: ['report.csv'], backendNodeId: 5 })
  const sent = heard[0]!.at(-1) as Extract<PageDrive, { op: 'send' }>
  expect(sent.params).toEqual({ files: [join(await realpath(folder), 'report.csv')], backendNodeId: 5 })
  for (const file of ['../secret.txt', join(root, 'secret.txt'), 'link.txt', '/etc/passwd']) {
    await expect(session.send('DOM.setFileInputFiles', { files: [file], backendNodeId: 5 }), file).rejects.toMatchObject({ kind: 'not_allowed' })
  }
  await expect(session.send('DOM.setFileInputFiles', { files: ['missing.csv'], backendNodeId: 5 })).rejects.toMatchObject({ kind: 'not_found' })
  await expect(session.send('DOM.setFileInputFiles', { files: [], backendNodeId: 5 })).rejects.toMatchObject({ kind: 'invalid_params' })
  expect(heard[0]!.filter((d) => d.op === 'send')).toHaveLength(1)
})

it("tells every app showing pages here the user's answer about a site, and asks one whether it's allowed", async () => {
  const { clients, heard } = apps(2)
  const pages = new Pages(clients)
  expect(await pages.site('t1', 'https://github.com/x')).toEqual({ site: 'github.com', allowed: false })
  await pages.allow('t1', 'github.com', true)
  expect(heard.map((list) => list.filter((d) => d.op === 'allow'))).toEqual([[{ op: 'allow', thread: 't1', site: 'github.com', always: true }], [{ op: 'allow', thread: 't1', site: 'github.com', always: true }]])
})

it('says there is no app to ask, with none here', async () => {
  const pages = new Pages({ offering: () => [] } as unknown as Clients)
  await expect(pages.site('t1', 'https://github.com/')).rejects.toMatchObject({ kind: 'no_page' })
  await expect(pages.allow('t1', 'github.com')).rejects.toMatchObject({ kind: 'no_page' })
})
