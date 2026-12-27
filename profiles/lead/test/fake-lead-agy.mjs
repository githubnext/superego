#!/usr/bin/env node
// Controlled fake Antigravity CLI (`agy`) speaking real ACP v1 NDJSON stdio + spawning the real Superego local stdio
// MCP bridge (`mcpServers`), for end-to-end tests of subscription-backed Lead coordination on Antigravity.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const stateDir = process.env.FAKE_LEAD_AGY_DIR
const sessionsDir = join(stateDir, 'sessions')
mkdirSync(sessionsDir, { recursive: true })
const signedIn = () => existsSync(join(stateDir, 'signed-in'))

const [command] = process.argv.slice(2)
if (command === '--version') { console.log('1.5.25'); process.exit(0) }
if (command === 'models') {
  if (!signedIn()) { console.error('Please sign in to view available models.'); process.exit(1) }
  console.log('Fetching available models...')
  console.log('gemini-4-neon-low\tGemini 4 Neon (Low)')
  console.log('gemini-4-neon-high\tGemini 4 Neon (High)')
  process.exit(0)
}
if (command !== 'acp') { console.error(`unknown command ${command}`); process.exit(2) }

const concurrencyFile = join(stateDir, 'concurrency.json')
function bumpConcurrency(delta, sessionId, role, note) {
  let data = { active: 0, maxActive: 0, events: [] }
  if (existsSync(concurrencyFile)) {
    try { data = JSON.parse(readFileSync(concurrencyFile, 'utf8')) } catch {}
  }
  data.active = Math.max(0, data.active + delta)
  if (data.active > data.maxActive) data.maxActive = data.active
  data.events.push({ sessionId, role, note, active: data.active, at: Date.now() })
  const tmp = `${concurrencyFile}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2))
  renameSync(tmp, concurrencyFile)
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } })

const sessions = new Map()
const mcpClients = new Map()
const cancels = new Map()
const hostPending = new Map()
let nextCallId = 1
let nextHostReqId = 1

function askHost(method, params) {
  const id = `agy-host-req-${nextHostReqId++}`
  return new Promise((resolve, reject) => {
    hostPending.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

function spawnMcpClient(cfg) {
  const env = { ...process.env }
  for (const entry of cfg.env ?? []) env[entry.name] = entry.value
  const child = spawn(cfg.command, cfg.args ?? [], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8')
  let nextId = 0
  let buf = ''
  const pending = new Map()
  const write = (msg) => { if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(msg)}\n`) }
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let at
    while ((at = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, at).trim()
      buf = buf.slice(at + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      }
    }
  })
  const request = (method, params) => {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      write({ jsonrpc: '2.0', id, method, params })
    })
  }
  const notify = (method, params) => write({ jsonrpc: '2.0', method, params })
  const close = () => {
    for (const p of pending.values()) p.reject(new Error('MCP closed'))
    pending.clear()
    child.stdin.end()
    child.kill('SIGTERM')
  }
  return { request, notify, close }
}

async function connectMcp(sessionId, mcpServers) {
  const prev = mcpClients.get(sessionId)
  if (prev) { prev.close(); mcpClients.delete(sessionId) }
  const first = (mcpServers ?? []).find((s) => s && typeof s.command === 'string')
  if (!first) return []
  const client = spawnMcpClient(first)
  mcpClients.set(sessionId, client)
  await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake-lead-agy', version: '1.5.25' } })
  client.notify('notifications/initialized', {})
  const listed = await client.request('tools/list', {})
  return (listed?.tools ?? []).map((t) => t.name)
}

function saveSession(rec) {
  const file = join(sessionsDir, `${rec.sessionId}.json`)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(rec, null, 2))
  renameSync(tmp, file)
}

async function callMcp(rec, name, args) {
  const client = mcpClients.get(rec.sessionId)
  const toolCallId = `agy-call-${nextCallId++}`
  update(rec.sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: name,
    kind: 'other',
    status: 'in_progress',
    rawInput: args,
  })
  const result = await client.request('tools/call', { name, arguments: args, _meta: { toolCallId } })
  rec.calls.push({ id: toolCallId, name, args, result })
  saveSession(rec)
  update(rec.sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: result.isError ? 'failed' : 'completed',
    rawOutput: (result.content ?? []).map((b) => b.text ?? '').join('\n'),
  })
  return result
}

function textOf(result) {
  return (result?.content ?? []).map((b) => b.text ?? '').join('\n')
}

const CONFIG_OPTIONS = [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'low', options: ['low', 'medium', 'high'].map((v) => ({ value: v, name: v })) },
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: ['default', 'accept-edits', 'auto', 'plan'].map((v) => ({ value: v, name: v })) },
]

async function handle(msg) {
  const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result })
  const fail = (code, message, data) => send({ jsonrpc: '2.0', id: msg.id, error: { code, message, ...(data !== undefined ? { data } : {}) } })

  if (msg.method === 'initialize') {
    return reply({
      protocolVersion: 1,
      agentInfo: { name: 'antigravity', version: '1.5.25' },
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { stdio: true },
        _meta: { antigravity: { systemPrompt: { append: true } } },
      },
    })
  }
  if (msg.method === 'session/new') {
    const sessionId = `agy-sess-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const mcpTools = await connectMcp(sessionId, msg.params?.mcpServers)
    const rec = {
      sessionId,
      cwd: msg.params?.cwd ?? process.cwd(),
      meta: msg.params?._meta,
      mcpTools,
      calls: [],
      turns: [],
    }
    sessions.set(sessionId, rec)
    saveSession(rec)
    return reply({
      sessionId,
      configOptions: CONFIG_OPTIONS,
      _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'free-tier' } } },
    })
  }
  if (msg.method === 'session/load' || msg.method === 'session/resume') {
    const sessionId = msg.params?.sessionId
    const file = join(sessionsDir, `${sessionId}.json`)
    if (!existsSync(file)) return fail(-32001, `No session ${sessionId}`)
    const rec = JSON.parse(readFileSync(file, 'utf8'))
    rec.mcpTools = await connectMcp(sessionId, msg.params?.mcpServers)
    sessions.set(sessionId, rec)
    saveSession(rec)
    return reply({
      sessionId,
      configOptions: CONFIG_OPTIONS,
      _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'free-tier' } } },
    })
  }
  if (msg.method === 'session/set_config_option' || msg.method === 'session/set_model' || msg.method === 'session/set_mode') {
    return reply({ configOptions: CONFIG_OPTIONS })
  }
  if (msg.method === 'session/cancel') {
    cancels.get(msg.params?.sessionId)?.()
    return
  }
  if (msg.method === 'session/prompt') {
    const sessionId = msg.params?.sessionId
    const rec = sessions.get(sessionId)
    const promptText = (msg.params?.prompt ?? []).map((b) => b.text ?? '').join('\n')
    const isLead = rec.mcpTools.includes('lane_start')
    const role = isLead ? 'lead' : 'child'
    rec.turns.push({ role, prompt: promptText })
    saveSession(rec)
    bumpConcurrency(1, sessionId, role, 'start')

    let cancelled = false
    let answer = 'Done.'
    // Decrement concurrency before sending the RPC response to stdout so the daemon/test can't observe the turn end
    // while concurrency.json still shows active=1 under load.
    let released = false
    const release = () => {
      if (released) return
      released = true
      cancels.delete(sessionId)
      bumpConcurrency(-1, sessionId, role, 'end')
    }
    const failTurn = (code, message, data) => { release(); return fail(code, message, data) }
    const replyTurn = (result) => { release(); return reply(result) }
    try {
      if (isLead && promptText.includes('Coordinate agy')) {
        const started = await callMcp(rec, 'lane_start', {
          title: 'Agy child',
          prompt: 'Create agy.txt and run checks',
          worktree: true,
        })
        const queuedId = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(started))?.[1] ?? 'Agy child'
        await callMcp(rec, 'board_plan', {
          title: 'Agy rollout',
          summary: 'Supervised Antigravity lane.',
          waves: [{ title: 'Wave 1', lanes: [queuedId] }],
        })
        await callMcp(rec, 'board_ask', {
          question: 'Ship agy?',
          options: ['Yes', 'No'],
          about: [queuedId],
        })
        answer = 'Queued Agy child and asked on board.'
      } else if (isLead && promptText.includes('Agy child') && /finished|Added agy\.txt/i.test(promptText)) {
        const childId = /\(thread:(\d+)\)/.exec(promptText)?.[1]
        if (childId) {
          await callMcp(rec, 'lane_land', { thread: childId })
          await callMcp(rec, 'lane_archive', { thread: childId })
          await callMcp(rec, 'board_plan', {
            title: 'Agy rollout',
            summary: 'Agy lane landed.',
            waves: [{ title: 'Wave 1', lanes: [{ ref: childId, landed: true }] }],
          })
          answer = `Landed Agy lane ${childId}.`
        }
      } else if (isLead && promptText.includes('Decision ')) {
        answer = 'Noted Agy decision.'
      } else if (isLead && promptText.includes('Test compatible agy lane profiles')) {
        await callMcp(rec, 'lane_start', { title: 'Agy blocked unallowed', prompt: 'Should fail', profile: 'unallowed-impl', worktree: false })
        await callMcp(rec, 'lane_start', { title: 'Agy blocked no-reports', prompt: 'Should fail', profile: 'no-reports', worktree: false })
        await callMcp(rec, 'lane_start', { title: 'Agy blocked broken', prompt: 'Should fail', profile: 'broken-impl', worktree: false })
        await callMcp(rec, 'lane_start', { title: 'Agy blocked wrong kind', prompt: 'Should fail', profile: 'claude-only', worktree: false })
        await callMcp(rec, 'lane_start', { title: 'Agy implementer lane', prompt: 'Agy quick done', profile: 'implementer', worktree: false })
        await callMcp(rec, 'lane_start', { title: 'Agy setting lane', prompt: 'Agy quick done', worktree: false })
        answer = 'Compatible agy lane profile checks complete.'
      } else if (isLead && promptText.includes('Queue then sign out')) {
        await callMcp(rec, 'lane_start', {
          title: 'Unavailable lane',
          prompt: 'Should fail on dispatch',
          worktree: false,
        })
        // Sign out before ending turn and wait for the test to refresh AGY_CHECK so deferred admission deterministically
        // sees `model_unavailable` when the parent releases its slot.
        rmSync(join(stateDir, 'signed-in'), { force: true })
        while (!existsSync(join(stateDir, 'release-parent'))) {
          await new Promise((r) => setTimeout(r, 20))
        }
        answer = 'Queued Unavailable lane.'
      } else if (isLead && promptText.includes("Couldn't start")) {
        answer = 'Noted failed lane admission.'
      } else if (isLead && promptText.includes('Test agy parent quota pause')) {
        const r1 = await callMcp(rec, 'lane_start', { title: 'Agy after parent quota', prompt: 'Agy slow serial work', worktree: false })
        const q1 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r1))?.[1] ?? 'Agy after parent quota'
        await callMcp(rec, 'board_ask', {
          question: 'Resume agy after parent quota?',
          options: ['Yes', 'Wait'],
          about: [q1],
        })
        return failTurn(-32005, 'RESOURCE_EXHAUSTED: Parent plan quota exhausted', {
          status: 'RESOURCE_EXHAUSTED',
          reason: 'QUOTA_EXCEEDED',
          resetTime: '2030-03-18T14:20:00.000Z',
        })
      } else if (isLead && promptText.includes('Test agy quota pause')) {
        const r1 = await callMcp(rec, 'lane_start', { title: 'Agy quota lane 1', prompt: 'Hit Antigravity quota limit', worktree: false })
        const r2 = await callMcp(rec, 'lane_start', { title: 'Agy queued lane 2', prompt: 'Agy run after resume', worktree: false })
        const q1 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r1))?.[1] ?? 'Agy quota lane 1'
        const q2 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r2))?.[1] ?? 'Agy queued lane 2'
        await callMcp(rec, 'board_plan', {
          title: 'Agy quota pause test',
          summary: 'Two Antigravity lanes.',
          waves: [{ title: 'Wave 1', lanes: [q1, q2] }],
        })
        await callMcp(rec, 'board_ask', {
          question: 'Continue Antigravity rollout?',
          options: ['Yes', 'Stop'],
          about: [q1],
        })
        answer = 'Queued Agy quota lane 1 and Agy queued lane 2.'
      } else if (isLead && promptText.includes('Start agy idle lane first')) {
        await callMcp(rec, 'lane_start', { title: 'Agy idle lane', prompt: 'Agy quick done', worktree: false })
        answer = 'Queued Agy idle lane.'
      } else if (isLead && promptText.includes('Queue child then request board_plan approval')) {
        const listed = textOf(await callMcp(rec, 'lane_list', {}))
        const idleId = /\(id (\d+)\)/.exec(listed)?.[1]
        const started = await callMcp(rec, 'lane_start', {
          title: 'Approval queued lane',
          prompt: 'Agy slow serial work',
          worktree: false,
        })
        const queuedId = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(started))?.[1] ?? 'Approval queued lane'
        if (idleId) {
          await callMcp(rec, 'lane_send', { thread: idleId, text: 'Followup after approval' })
        }
        await callMcp(rec, 'board_ask', {
          question: 'Ship approved plan?',
          options: ['Yes', 'No'],
          about: [queuedId],
        })
        // Request ACP permission mid-turn (same session/prompt) before calling board_plan.
        const permCallId = `agy-perm-${nextCallId++}`
        const permCall = {
          toolCallId: permCallId,
          title: 'board_plan',
          kind: 'other',
          status: 'pending',
          rawInput: { server: 'superego', tool: 'board_plan', title: 'Approved plan' },
        }
        update(sessionId, { sessionUpdate: 'tool_call', ...permCall, status: 'in_progress' })
        update(sessionId, { sessionUpdate: 'tool_call_update', ...permCall, status: 'pending' })
        const outcome = await askHost('session/request_permission', {
          sessionId,
          toolCall: { sessionUpdate: 'tool_call', ...permCall },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        })
        const allowed = outcome?.outcome?.outcome === 'selected' && outcome?.outcome?.optionId === 'allow'
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: permCallId, status: allowed ? 'completed' : 'failed' })
        if (allowed) {
          await callMcp(rec, 'board_plan', {
            title: 'Approved plan',
            summary: 'Planned after vendor approval.',
            waves: [{ title: 'Wave 1', lanes: [queuedId] }],
          })
          answer = 'Approved board_plan and queued lane.'
        } else {
          answer = 'Permission denied.'
        }
      } else if (isLead && promptText.includes('Test agy auth blocked')) {
        rmSync(join(stateDir, 'signed-in'), { force: true })
        return failTurn(-32000, 'Authentication required: please sign in to Antigravity')
      } else if (isLead && promptText.includes('Test agy concurrent relay race')) {
        const listed = textOf(await callMcp(rec, 'lane_list', {}))
        const idleId = /\(id (\d+)\)/.exec(listed)?.[1]
        const r1 = await callMcp(rec, 'lane_start', { title: 'Agy race child', prompt: 'Agy slow serial work', worktree: false })
        const q1 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r1))?.[1] ?? 'Agy race child'
        await callMcp(rec, 'board_ask', {
          question: 'Approve concurrent relay?',
          options: ['Yes', 'No'],
          about: [q1],
        })
        if (idleId) {
          await callMcp(rec, 'lane_send', { thread: idleId, text: 'Held note during race' })
        }
        writeFileSync(join(stateDir, 'race-parent-ready'), sessionId)
        while (!existsSync(join(stateDir, 'release-race-parent'))) {
          await new Promise((r) => setTimeout(r, 10))
        }
        answer = 'Queued race child, held note, and asked decision.'
      } else if (isLead && promptText.includes('Test agy ordinary error')) {
        await callMcp(rec, 'lane_start', { title: 'Agy ordinary error lane', prompt: 'Agy fail ordinary', worktree: false })
        await callMcp(rec, 'lane_start', { title: 'Agy followup lane', prompt: 'Agy run after resume', worktree: false })
        answer = 'Queued Agy ordinary error lane and followup.'
      } else if (!isLead && promptText.includes('Hit Antigravity quota limit')) {
        const editId = `agy-partial-${nextCallId++}`
        update(sessionId, { sessionUpdate: 'tool_call', toolCallId: editId, name: 'write_file', title: 'write_file', kind: 'edit', status: 'in_progress', rawInput: { path: join(rec.cwd, 'partial.txt') } })
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: editId, status: 'completed', rawOutput: {}, content: [{ type: 'content', content: { type: 'text', text: 'Wrote partial.txt' } }] })
        return failTurn(-32005, 'RESOURCE_EXHAUSTED: Plan quota exhausted', {
          status: 'RESOURCE_EXHAUSTED',
          reason: 'QUOTA_EXCEEDED',
          resetTime: '2030-03-18T14:20:00.000Z',
        })
      } else if (!isLead && promptText.includes('Agy fail ordinary')) {
        return failTurn(-32603, 'Internal tool failure: file not found')
      } else if (!isLead && promptText.includes('Agy quick done')) {
        answer = 'Agy quick done completed.'
      } else if (!isLead && (promptText.includes('Agy slow serial work') || promptText.includes('Followup after approval') || promptText.includes('Held note during race') || promptText.includes('Concurrent sendBack'))) {
        await new Promise((r) => setTimeout(r, 140))
        answer = `Agy completed: ${promptText.slice(0, 60)}`
      } else if (!isLead && promptText.includes('Agy run after resume')) {
        answer = 'Agy queued lane 2 completed after resume.'
      } else if (!isLead && promptText.includes('Create agy.txt')) {
        writeFileSync(join(rec.cwd, 'agy.txt'), 'Hello from Antigravity lane!\n')
        const editId = `agy-edit-${nextCallId++}`
        update(sessionId, { sessionUpdate: 'tool_call', toolCallId: editId, name: 'write_file', title: 'write_file', kind: 'edit', status: 'in_progress', rawInput: { path: join(rec.cwd, 'agy.txt') } })
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: editId, status: 'completed', rawOutput: {}, content: [{ type: 'content', content: { type: 'text', text: 'Wrote agy.txt' } }] })
        execFileSync('git', ['-C', rec.cwd, 'add', 'agy.txt'])
        execFileSync('git', ['-C', rec.cwd, '-c', 'user.email=test@test', '-c', 'user.name=Test', 'commit', '-qm', 'Add agy.txt'])
        const checkId = `agy-bash-${nextCallId++}`
        const checkOut = 'Test Files  1 passed (1)\nTests  1 passed (1)\n'
        update(sessionId, { sessionUpdate: 'tool_call', toolCallId: checkId, name: 'run_command', title: 'pnpm test', kind: 'execute', status: 'in_progress', rawInput: { CommandLine: 'pnpm test' } })
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: checkId, status: 'completed', rawOutput: { output: checkOut, exit_code: 0 }, content: [{ type: 'content', content: { type: 'text', text: checkOut } }] })
        answer = 'Added agy.txt and ran pnpm test (1 passed).'
      }

      if (!cancelled) {
        update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } })
      }
      replyTurn({ stopReason: cancelled ? 'cancelled' : 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } })
    } finally {
      release()
    }
  }
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let at
  while ((at = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, at).trim()
    buf = buf.slice(at + 1)
    if (line) {
      const msg = JSON.parse(line)
      if (msg.id !== undefined && !msg.method && hostPending.has(msg.id)) {
        const p = hostPending.get(msg.id)
        hostPending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      } else {
        void handle(msg).catch((err) => { console.error('fake-lead-agy error:', err); process.exit(1) })
      }
    }
  }
})
process.on('exit', () => {
  for (const c of mcpClients.values()) c.close()
})
