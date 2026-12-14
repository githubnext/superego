import { lstat, readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { LiveDoc, type ToolRegistration } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import type { ProfileDevelopment } from '@superegotools/protocol'
import type { Host } from './host.ts'
import { projectFolders } from './project-files.ts'

export type Writers = Pick<Host, 'mounted' | 'allowances'>

export function inProject(active: ProfileDevelopment, cwd: string, file: string) {
  return file.startsWith(active.dir + sep) && projectFolders(cwd).includes(resolve(active.dir, '../../..'))
}

/** A whole-file replacement has no read of its own. Only ENOENT means creation. */
async function original(file: string) {
  try {
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!info) return null
    if (info.isFile()) return await readFile(file)
  } catch (error) { console.error(`Reading ${file} before replacing it:`, error) }
  return undefined
}

/** Decorate just this native invocation, not the shared environment or tools called by name.
 * Keep pi's mutation queue, matching, BOM and newline handling. The bytes are known inside that queue. */
export function nativeWriter(tool: ToolRegistration, host?: Writers): ToolRegistration {
  if (!host) return tool
  const { allowances, mounted } = host
  return { ...tool, async execute(args, api, context) {
    const active = allowances.development
    const env = api.env
    const thread = mounted.get(String(api.conversationId))
    if (!active || !(env instanceof NodeExecutionEnv) || !thread?.live?.run || thread.meta.agent || thread.meta.hidden ||
        thread.meta.cwd !== env.cwd || thread.meta.without?.includes('coding-tools')) return tool.execute(args, api, context)
    let input: { path: string; text: string } | undefined
    const local: NodeExecutionEnv = Object.create(env)
    local.readTextFile = async (path, ctx) => {
      const result = await env.readTextFile(path, ctx)
      if (result.ok) input = { path, text: result.value }
      return result
    }
    local.writeFile = async (path, content, ctx) => {
      const save = () => env.writeFile(path, content, ctx)
      if (!inProject(active, env.cwd, path)) return save()
      const before = tool.name === 'write' ? await original(path) : input?.path === path ? input.text : undefined
      // A top-level tool call issued by this model, not executeTool() from another tool.
      const live = await api.snapshot(LiveDoc, api.conversationId, context).catch((error) => {
        console.error(`Checking the agent writing ${path}:`, error)
        return undefined
      })
      const authorized = live?.run && live.tools?.some((slot) => slot.taskId === api.taskId && slot.callId === api.callId &&
        slot.name === tool.name && slot.status === 'running' && !slot.unoffered)
      const now = allowances.development
      if (!authorized || before === undefined || now?.expiresAt !== active.expiresAt || now.dir !== active.dir ||
          mounted.get(String(api.conversationId)) !== thread || !thread.live?.run) return save()
      return allowances.verifiedWrite(path, before, content, async () => {
        const result = await save()
        if (!result.ok) throw result.error
        return result
      })
    }
    return tool.execute(args, Object.create(api, { env: { value: local } }), context)
  } }
}
