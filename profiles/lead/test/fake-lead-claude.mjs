#!/usr/bin/env node
// Controlled fake Claude Code CLI speaking the real Agent SDK stream-json + control_request stdio protocol,
// for end-to-end tests of subscription-backed Lead coordination (parent + child lanes, real in-process MCP,
// real git worktree commits + proof checks, concurrency cap 1 tracking, cancellation, and failed admission).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.325 (Claude Code)\n')
  process.exit(0)
}
if (args[0] === 'auth' && args[1] === 'status') {
  const dir = process.env.FAKE_LEAD_CLAUDE_DIR
  const signedOut = dir && existsSync(join(dir, 'signed-out'))
  process.stdout.write(`${JSON.stringify(signedOut ? { loggedIn: false } : { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })}\n`)
  process.exit(0)
}

const stateDir = process.env.FAKE_LEAD_CLAUDE_DIR
const sessionsDir = join(stateDir, 'sessions')
mkdirSync(sessionsDir, { recursive: true })

// Extract `--append-system-prompt` from argv if present.
let appendSystemPrompt
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--append-system-prompt' && args[i + 1] !== undefined) {
    appendSystemPrompt = args[i + 1]
    break
  }
}

const sessionId = `claude-sess-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
const sessionFile = join(sessionsDir, `${sessionId}.json`)
const concurrencyFile = join(stateDir, 'concurrency.json')

function bumpConcurrency(delta, role, note) {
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

const record = {
  sessionId,
  cwd: process.cwd(),
  argv: args,
  appendSystemPrompt,
  mcpTools: [],
  calls: [],
  turns: [],
  interrupted: false,
}
const save = () => {
  const tmp = `${sessionFile}.tmp`
  writeFileSync(tmp, JSON.stringify(record, null, 2))
  renameSync(tmp, sessionFile)
}
save()

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
let nextReq = 1
let nextRpc = 1
const pending = new Map()
let initialized = false
let interrupted = false
let interruptResolve

function controlRequest(request) {
  const requestId = `req_${nextReq++}`
  return new Promise((resolve, reject) => {
    pending.set(requestId, { resolve, reject })
    send({ type: 'control_request', request_id: requestId, request })
  })
}

async function mcpRequest(method, params = {}) {
  const id = nextRpc++
  const res = await controlRequest({
    subtype: 'mcp_message',
    server_name: 'superego',
    message: { jsonrpc: '2.0', id, method, params },
  })
  return res.mcp_response
}

async function mcpNotify(method, params = {}) {
  await controlRequest({
    subtype: 'mcp_message',
    server_name: 'superego',
    message: { jsonrpc: '2.0', method, params },
  })
}

async function callMcp(name, input) {
  const toolUseId = `toolu_${nextReq++}`
  send({
    type: 'assistant',
    message: {
      id: `msg_${nextReq++}`,
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'tool_use', id: toolUseId, name: `mcp__superego__${name}`, input }],
    },
    session_id: sessionId,
  })
  const res = await mcpRequest('tools/call', {
    name,
    arguments: input,
    _meta: { 'claudecode/toolUseId': toolUseId },
  })
  const result = res?.result ?? { content: [{ type: 'text', text: res?.error?.message ?? 'error' }], isError: true }
  record.calls.push({ id: toolUseId, name, input, result })
  save()
  send({
    type: 'user',
    message: {
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: result.content ?? [],
        is_error: Boolean(result.isError),
      }],
    },
    session_id: sessionId,
  })
  return result
}

function textOf(result) {
  return (result?.content ?? []).map((b) => b.text ?? '').join('\n')
}

function emitNativeTool(name, input, outputText) {
  const id = `toolu_${nextReq++}`
  send({
    type: 'assistant',
    message: {
      id: `msg_${nextReq++}`,
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'tool_use', id, name, input }],
    },
    session_id: sessionId,
  })
  send({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: outputText }], is_error: false }],
    },
    session_id: sessionId,
  })
}

async function handleTurn(userText) {
  interrupted = false
  interruptResolve = undefined
  if (!initialized) {
    initialized = true
    send({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      claude_code_version: '2.1.325',
      model: 'claude-sonnet-4-5',
      apiKeySource: 'none',
      permissionMode: 'auto',
      mcp_servers: [{ name: 'superego', status: 'connected', source: 'sdk' }],
    })
    await mcpRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'fake-lead-claude', version: '1.0.0' },
    })
    await mcpNotify('notifications/initialized')
    const listed = await mcpRequest('tools/list')
    record.mcpTools = (listed?.result?.tools ?? []).map((t) => t.name)
    save()
  }

  const isLead = record.mcpTools.includes('lane_start')
  const role = isLead ? 'lead' : 'child'
  record.turns.push({ role, prompt: userText })
  save()
  bumpConcurrency(1, role, 'start')

  let answer = 'Done.'
  // Decrement concurrency before sending the result frame to stdout so the daemon/test can't observe the turn end
  // while concurrency.json still shows active=1 under load.
  let released = false
  const release = () => {
    if (released) return
    released = true
    bumpConcurrency(-1, role, 'end')
  }
  const sendResult = (msg) => { release(); send(msg) }
  try {
    if (isLead && userText.includes('Coordinate greeting')) {
      const started = await callMcp('lane_start', {
        title: 'Add greeting',
        prompt: 'Create greeting.txt and run checks',
        worktree: true,
      })
      const queuedId = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(started))?.[1] ?? 'Add greeting'
      await callMcp('board_plan', {
        title: 'Greeting rollout',
        summary: 'One supervised lane.',
        waves: [{ title: 'Build', lanes: [queuedId] }],
      })
      await callMcp('board_ask', {
        question: 'Include exclamation mark?',
        options: ['Yes', 'No'],
        about: [queuedId],
      })
      answer = 'Queued Add greeting and put one decision on the board.'
    } else if (isLead && userText.includes('Add greeting') && /finished|Added greeting\.txt/i.test(userText)) {
      // Extract child thread id from thread link `[Add greeting](thread:<id>)`.
      const childId = /\(thread:(\d+)\)/.exec(userText)?.[1]
      if (childId) {
        await callMcp('lane_read', { thread: childId })
        await callMcp('lane_land', { thread: childId })
        await callMcp('lane_archive', { thread: childId })
        await callMcp('board_plan', {
          title: 'Greeting rollout',
          summary: 'Landed and archived.',
          waves: [{ title: 'Build', lanes: [{ ref: childId, landed: true }] }],
        })
        answer = `Landed and archived lane ${childId}.`
      } else {
        answer = 'Received child report.'
      }
    } else if (isLead && userText.includes('Decision ')) {
      answer = 'Noted your board decision.'
    } else if (isLead && userText.includes('Test failed admission')) {
      await callMcp('lane_start', { title: 'Bad profile', prompt: 'Should fail', profile: 'pinned' })
      await callMcp('lane_start', { title: 'Bad remote', prompt: 'Should fail', machine: 'box' })
      await callMcp('lane_start', { title: 'Bad cwd', prompt: 'Should fail', cwd: '/nonexistent/lead/folder' })
      answer = 'Failed admission checks complete.'
    } else if (isLead && userText.includes('Test compatible lane profiles')) {
      await callMcp('lane_start', { title: 'Blocked unallowed', prompt: 'Should fail', profile: 'unallowed-impl', worktree: false })
      await callMcp('lane_start', { title: 'Blocked lead', prompt: 'Should fail', profile: 'lead', worktree: false })
      await callMcp('lane_start', { title: 'Blocked no-reports', prompt: 'Should fail', profile: 'no-reports', worktree: false })
      await callMcp('lane_start', { title: 'Blocked broken', prompt: 'Should fail', profile: 'broken-impl', worktree: false })
      await callMcp('lane_start', { title: 'Blocked native', prompt: 'Should fail', profile: 'native-only', worktree: false })
      await callMcp('lane_start', { title: 'Implementer lane', prompt: 'Quick done', profile: 'implementer', worktree: false })
      await callMcp('lane_start', { title: 'Setting lane', prompt: 'Quick done', worktree: false })
      answer = 'Compatible lane profile checks complete.'
    } else if (isLead && userText.includes('Try setting lane once')) {
      await callMcp('lane_start', { title: 'Setting check lane', prompt: 'Quick done', worktree: false })
      answer = 'Setting check done.'
    } else if (isLead && userText.includes('Start cancellable lane')) {
      await callMcp('lane_start', { title: 'Slow lane', prompt: 'Hold until cancelled', worktree: false })
      answer = 'Queued Slow lane.'
    } else if (isLead && userText.includes('Start recovery lane')) {
      await callMcp('lane_start', { title: 'Recovery lane', prompt: 'Quick done', worktree: false })
      answer = 'Queued Recovery lane.'
    } else if (isLead && userText.includes('Test cancelling queued lanes')) {
      const ids = []
      for (const title of ['First lane', 'Cancelled lane', 'Last lane']) {
        const started = await callMcp('lane_start', { title, prompt: 'Quick done', worktree: false })
        ids.push(/Queued as (queued-\w+)/.exec(textOf(started))[1])
      }
      await callMcp('board_plan', { title: 'Cancelling', waves: [{ lanes: ids }] })
      await callMcp('lane_archive', { thread: ids[1] })
      answer = 'Cancelled one.'
    } else if (isLead && userText.includes('Test serialization')) {
      const r1 = await callMcp('lane_start', { title: 'Serial lane 1', prompt: 'Slow serial work 1', worktree: false })
      const r2 = await callMcp('lane_start', { title: 'Serial lane 2', prompt: 'Slow serial work 2', worktree: false })
      const q1 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r1))?.[1] ?? 'Serial lane 1'
      await callMcp('board_ask', {
        question: 'Approve serial rollout?',
        options: ['Yes', 'No'],
        about: [q1],
      })
      answer = 'Queued Serial lane 1 and Serial lane 2.'
    } else if (isLead && userText.includes('Send followups to both lanes')) {
      const listed = textOf(await callMcp('lane_list', {}))
      const ids = [...listed.matchAll(/\(id (\d+)\)/g)].map((m) => m[1])
      for (const id of ids) {
        await callMcp('lane_send', { thread: id, text: `Followup for lane ${id}` })
      }
      // Small delay while parent is still in its turn so any overlapping immediate child start would show in maxActive.
      await new Promise((r) => setTimeout(r, 120))
      answer = `Queued followups for ${ids.length} lanes.`
    } else if (isLead && userText.includes('Test parent quota queued only')) {
      await callMcp('lane_start', { title: 'Only queued child', prompt: 'Slow serial work after parent quota', worktree: false })
      send({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: 1900000000 },
        uuid: `rl_${nextReq++}`,
        session_id: sessionId,
      })
      sendResult({
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Parent rate limit exceeded',
        session_id: sessionId,
        usage: { input_tokens: 10, output_tokens: 0 },
      })
      return
    } else if (isLead && userText.includes('Start idle lane first')) {
      await callMcp('lane_start', { title: 'Existing idle lane', prompt: 'Quick done', worktree: false })
      answer = 'Queued Existing idle lane.'
    } else if (isLead && userText.includes('Test parent quota pause')) {
      const r1 = await callMcp('lane_start', { title: 'After parent quota', prompt: 'Slow serial work after parent quota', worktree: false })
      const q1 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r1))?.[1] ?? 'After parent quota'
      await callMcp('board_ask', {
        question: 'Resume after parent quota?',
        options: ['Yes', 'Wait'],
        about: [q1],
      })
      send({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: 1900000000 },
        uuid: `rl_${nextReq++}`,
        session_id: sessionId,
      })
      sendResult({
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Parent rate limit exceeded',
        session_id: sessionId,
        usage: { input_tokens: 10, output_tokens: 0 },
      })
      return
    } else if (isLead && userText.includes('Test quota pause')) {
      const r1 = await callMcp('lane_start', { title: 'Quota lane 1', prompt: 'Hit Claude quota limit', worktree: false })
      const r2 = await callMcp('lane_start', { title: 'Queued lane 2', prompt: 'Run after resume', worktree: false })
      const q1 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r1))?.[1] ?? 'Quota lane 1'
      const q2 = /Queued as (queued-[a-z0-9-]+)/i.exec(textOf(r2))?.[1] ?? 'Queued lane 2'
      await callMcp('board_plan', {
        title: 'Quota pause test',
        summary: 'Two sequential lanes.',
        waves: [{ title: 'Wave 1', lanes: [q1, q2] }],
      })
      await callMcp('board_ask', {
        question: 'Proceed after quota resets?',
        options: ['Yes', 'Hold'],
        about: [q1],
      })
      answer = 'Queued Quota lane 1 and Queued lane 2.'
    } else if (isLead && userText.includes('Test non-quota warning and error')) {
      await callMcp('lane_start', { title: 'Ordinary error lane', prompt: 'Fail with ordinary error', worktree: false })
      await callMcp('lane_start', { title: 'Followup lane', prompt: 'Run after resume', worktree: false })
      answer = 'Queued ordinary error lane and followup.'
    } else if (!isLead && userText.includes('Hit Claude quota limit')) {
      emitNativeTool('Write', { file_path: join(process.cwd(), 'partial.txt') }, 'Wrote partial.txt')
      send({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: 1900000000 },
        uuid: `rl_${nextReq++}`,
        session_id: sessionId,
      })
      sendResult({
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Rate limit exceeded',
        session_id: sessionId,
        usage: { input_tokens: 10, output_tokens: 0 },
      })
      return
    } else if (!isLead && userText.includes('Fail with ordinary error')) {
      send({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.8, resetsAt: 1900000000 },
        uuid: `rl_${nextReq++}`,
        session_id: sessionId,
      })
      sendResult({
        type: 'result',
        subtype: 'success',
        is_error: true,
        result: 'Tool execution failed: missing fixture',
        session_id: sessionId,
        usage: { input_tokens: 10, output_tokens: 0 },
      })
      return
    } else if (!isLead && (userText.includes('Slow serial work') || userText.includes('Followup for lane') || userText.includes('Sendback serial'))) {
      if (userText.includes('Slow serial work 1')) writeFileSync(join(stateDir, 'serial-1-running'), sessionId)
      await new Promise((r) => setTimeout(r, 140))
      answer = `Completed: ${userText.slice(0, 60)}`
    } else if (!isLead && userText.includes('Run after resume')) {
      answer = 'Queued lane 2 completed after resume.'
    } else if (!isLead && userText.includes('Create greeting.txt')) {
      // Real git worktree edit + commit + passing check for Lead's proof gate.
      writeFileSync(join(process.cwd(), 'greeting.txt'), 'Hello from supervised lane!\n')
      emitNativeTool('Write', { file_path: join(process.cwd(), 'greeting.txt') }, 'Wrote greeting.txt')
      execFileSync('git', ['-C', process.cwd(), 'add', 'greeting.txt'])
      execFileSync('git', ['-C', process.cwd(), '-c', 'user.email=test@test', '-c', 'user.name=Test', 'commit', '-qm', 'Add greeting'])
      emitNativeTool('Bash', { command: 'pnpm test' }, 'Test Files  1 passed (1)\nTests  1 passed (1)\n')
      answer = 'Added greeting.txt and ran pnpm test (1 passed).'
    } else if (!isLead && userText.includes('Hold until cancelled')) {
      writeFileSync(join(stateDir, 'child-holding'), sessionId)
      await new Promise((resolve) => {
        if (interrupted) return resolve()
        interruptResolve = resolve
      })
      answer = 'Stopped.'
    } else if (!isLead && userText.includes('Quick done')) {
      answer = 'Recovery lane finished cleanly.'
    }

    if (!interrupted) {
      send({
        type: 'assistant',
        message: {
          id: `msg_${nextReq++}`,
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          content: [{ type: 'text', text: answer }],
        },
        session_id: sessionId,
      })
    }
    sendResult({
      type: 'result',
      subtype: interrupted ? 'error_during_execution' : 'success',
      is_error: false,
      result: answer,
      session_id: sessionId,
      usage: { input_tokens: 10, output_tokens: 5 },
    })
  } finally {
    release()
  }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.type === 'control_response') {
    const p = pending.get(msg.response?.request_id)
    if (!p) return
    pending.delete(msg.response.request_id)
    if (msg.response.subtype === 'error') p.reject(new Error(msg.response.error ?? 'control error'))
    else p.resolve(msg.response.response ?? {})
    return
  }
  if (msg.type === 'control_request') {
    const subtype = msg.request?.subtype
    if (subtype === 'initialize') {
      if (msg.request?.appendSystemPrompt) record.appendSystemPrompt = msg.request.appendSystemPrompt
      save()
      send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { commands: [], output_style: 'default', available_output_styles: ['default'] } } })
    } else if (subtype === 'interrupt') {
      interrupted = true
      record.interrupted = true
      save()
      interruptResolve?.()
      send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    } else if (subtype === 'mcp_status') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { mcpServers: [{ name: 'superego', status: 'connected' }] } } })
    } else {
      send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } })
    }
    return
  }
  if (msg.type === 'user') {
    const content = msg.message?.content
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((b) => (typeof b === 'string' ? b : b.text ?? '')).join('\n')
        : ''
    void handleTurn(text)
  }
})
