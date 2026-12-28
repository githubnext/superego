#!/usr/bin/env node
// A tiny fake Claude Code speaking the Claude Agent SDK's stream-json + control_request stdio protocol,
// for isolated e2e tests of Superego's real in-process MCP tools without a live account or installed `claude`.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('2.1.325 (Claude Code)\n')
  process.exit(0)
}
if (args[0] === 'auth' && args[1] === 'status') {
  process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })}\n`)
  process.exit(0)
}

/** Written whole, as the tests read these files while it runs: a write in place is an empty file for a moment. */
const write = (path, value) => {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value, null, 2))
  renameSync(temp, path)
}

const scenarioPath = process.env.FAKE_CLAUDE_SCENARIO
const reportPath = process.env.FAKE_CLAUDE_REPORT
const sessionsPath = process.env.FAKE_CLAUDE_SESSIONS
const logPath = process.env.FAKE_CLAUDE_LOG
const readScenario = () => (scenarioPath ? JSON.parse(readFileSync(scenarioPath, 'utf8')) : { steps: [] })
let scenario = readScenario()

const resumeEq = args.find((a) => a.startsWith('--resume='))
const resumeIdx = args.indexOf('--resume')
const resumeId = resumeEq ? resumeEq.slice('--resume='.length) : (resumeIdx >= 0 ? args[resumeIdx + 1] : undefined)

if (logPath) {
  const entry = {
    argv: args,
    resumeId: resumeId ?? null,
    hasAnthropicKey: Object.keys(process.env).some((k) => k.startsWith('ANTHROPIC_') || k === 'CLAUDE_CODE_OAUTH_TOKEN'),
  }
  let lines = []
  try { lines = JSON.parse(readFileSync(logPath, 'utf8')) } catch {}
  lines.push(entry)
  write(logPath, lines)
}

const readSessions = () => {
  if (!sessionsPath) return undefined
  try { return JSON.parse(readFileSync(sessionsPath, 'utf8')) } catch { return {} }
}
const writeSessions = (sessions) => {
  if (sessionsPath) write(sessionsPath, sessions)
}

// Simulate real `claude --resume <missing>` exiting immediately on stderr before any init.
if (sessionsPath && resumeId && (scenario.failResumeMode ?? 'stderr') === 'stderr') {
  const sessions = readSessions()
  if (!sessions[resumeId]) {
    process.stderr.write(`No conversation found with session ID: ${resumeId}\n`)
    process.exit(1)
  }
}

const report = {
  argv: process.argv.slice(2),
  appendSystemPrompt: undefined,
  mcpTools: [],
  calls: [],
  permissions: [],
  interrupted: false,
  turns: 0,
  mcpStatusCalls: 0,
}
const save = () => {
  if (reportPath) write(reportPath, report)
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)

let nextReq = 1
let nextRpc = 1
const pending = new Map()

function controlRequest(request, { requestId = `req_${nextReq++}`, signal } = {}) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      pending.delete(requestId)
      send({ type: 'control_cancel_request', request_id: requestId })
      reject(new Error('cancelled'))
    }
    if (signal) {
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    pending.set(requestId, {
      resolve: (v) => { signal?.removeEventListener('abort', onAbort); resolve(v) },
      reject: (e) => { signal?.removeEventListener('abort', onAbort); reject(e) },
    })
    send({ type: 'control_request', request_id: requestId, request })
  })
}

async function mcpRequest(method, params = {}, options = {}) {
  const id = nextRpc++
  const res = await controlRequest({
    subtype: 'mcp_message',
    server_name: 'superego',
    message: { jsonrpc: '2.0', id, method, params },
  }, options)
  return res.mcp_response
}

async function mcpNotify(method, params = {}) {
  await controlRequest({
    subtype: 'mcp_message',
    server_name: 'superego',
    message: { jsonrpc: '2.0', method, params },
  })
}

let interrupted = false
let running = false
let turnIndex = 0
let initialized = false

async function runTurn(userUuid) {
  if (running) return
  running = true
  interrupted = false
  scenario = readScenario()
  const turn = Array.isArray(scenario.turns) ? (scenario.turns[turnIndex] ?? scenario.turns.at(-1) ?? {}) : scenario
  const currentTurn = turnIndex++
  report.turns += 1
  save()
  try {
    // Handle signed-out scenario before emitting init or running steps.
    if (turn.signedOut || scenario.signedOut) {
      send({
        type: 'assistant',
        error: 'authentication_failed',
        message: { id: 'msg_auth', role: 'assistant', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] },
      })
      send({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['Not logged in · Please run /login'],
        user_message_uuid: userUuid,
      })
      return
    }

    // Handle missing resume session via error result when failResumeMode === 'result'.
    let activeSessionId = turn.sessionId ?? scenario.sessionId ?? 'fake-session-1'
    let sessionAnswer
    if (sessionsPath) {
      const sessions = readSessions()
      if (resumeId) {
        if (!sessions[resumeId]) {
          send({
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            errors: [`No conversation found with session ID: ${resumeId}`],
            user_message_uuid: userUuid,
          })
          return
        }
        sessions[resumeId].turns += 1
        writeSessions(sessions)
        activeSessionId = resumeId
        sessionAnswer = `Turn ${sessions[resumeId].turns} of ${resumeId}`
      } else {
        const nextId = `sess-${Object.keys(sessions).length + 1}-${Date.now()}`
        sessions[nextId] = { turns: 1 }
        writeSessions(sessions)
        activeSessionId = nextId
        sessionAnswer = `Turn 1 of ${nextId}`
      }
    }

    const emitInit = turn.emitInit ?? (currentTurn === 0 || !scenario.skipInitOnWarm)
    if (emitInit) {
      send({
        type: 'system',
        subtype: 'init',
        session_id: activeSessionId,
        claude_code_version: '2.1.325',
        model: turn.model ?? scenario.model ?? 'claude-sonnet-4-5',
        apiKeySource: turn.apiKeySource ?? scenario.apiKeySource ?? 'none',
        permissionMode: 'auto',
        mcp_servers: turn.mcpServers ?? scenario.mcpServers ?? [{ name: 'superego', status: 'connected', source: 'sdk' }],
      })
    }

    // Initialize the in-process Superego MCP server and list its tools once per process unless skipped.
    const connectMcp = turn.connectMcp ?? scenario.connectMcp ?? true
    if (!initialized && connectMcp) {
      initialized = true
      await mcpRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'fake-claude', version: '1.0.0' },
      })
      await mcpNotify('notifications/initialized')
      const listed = await mcpRequest('tools/list')
      report.mcpTools = (listed?.result?.tools ?? []).map((t) => t.name)
      save()
    }

    let msgSeq = 1
    let callSeq = 1
    const runningOn = []
    for (const step of turn.steps ?? []) {
      if (interrupted) break
      if (step.type === 'mcp_call') {
        const toolUseId = step.id ?? `toolu_${callSeq++}`
        const mcpToolName = `mcp__superego__${step.name}`
        send({
          type: 'assistant',
          message: {
            id: `msg_${msgSeq++}`,
            role: 'assistant',
            content: [{ type: 'tool_use', id: toolUseId, name: mcpToolName, input: step.arguments ?? {} }],
          },
        })
        const rpcId = nextRpc++
        let callPromise = controlRequest({
          subtype: 'mcp_message',
          server_name: 'superego',
          message: {
            jsonrpc: '2.0',
            id: rpcId,
            method: 'tools/call',
            params: {
              name: step.name,
              arguments: step.arguments ?? {},
              _meta: { 'claudecode/toolUseId': toolUseId },
            },
          },
        }, { requestId: `mcp_call_${toolUseId}` }).then((res) => res.mcp_response)

        if (step.cancelAfterMs !== undefined) {
          callPromise = Promise.race([
            callPromise,
            new Promise((resolve) => {
              setTimeout(() => {
                void mcpNotify('notifications/cancelled', { requestId: rpcId, reason: 'cancelled' })
                resolve({ result: { isError: true, content: [{ type: 'text', text: 'Stopped' }] } })
              }, step.cancelAfterMs)
            }),
          ])
        }

        const response = await callPromise
        if (interrupted) break
        const result = response?.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(response?.error ?? 'no result') }] }
        report.calls.push({ id: toolUseId, name: step.name, result })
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
        })
      } else if (step.type === 'can_use_tool') {
        const toolUseId = step.id ?? `toolu_${callSeq++}`
        send({
          type: 'assistant',
          message: {
            id: `msg_${msgSeq++}`,
            role: 'assistant',
            content: [{ type: 'tool_use', id: toolUseId, name: step.toolName, input: step.input ?? {} }],
          },
        })
        const asked = controlRequest({
          subtype: 'can_use_tool',
          tool_name: step.toolName,
          input: step.input ?? {},
          tool_use_id: toolUseId,
          ...(step.mcpServer ? { mcp_server: step.mcpServer } : {}),
        })
        // Calls made together: each asks without waiting for the last, and runs on once allowed.
        if (step.runsOn) {
          runningOn.push(asked.then((perm) => {
            report.permissions.push({ id: toolUseId, toolName: step.toolName, response: perm })
            save()
            return new Promise(() => {})
          }))
          continue
        }
        const perm = await asked
        report.permissions.push({ id: toolUseId, toolName: step.toolName, response: perm })
        save()
        send({
          type: 'user',
          message: {
            role: 'user',
            content: [{
              type: 'tool_result',
              tool_use_id: toolUseId,
              content: [{ type: 'text', text: perm.behavior === 'allow' ? 'allowed' : (perm.message ?? 'denied') }],
              is_error: perm.behavior !== 'allow',
            }],
          },
        })
      }
    }

    await Promise.all(runningOn)
    if (!interrupted) {
      if (turn.failAfterWork || scenario.failAfterWork) {
        send({
          type: 'assistant',
          message: {
            id: `msg_${msgSeq++}`,
            role: 'assistant',
            content: [{ type: 'text', text: 'Partial work already done.' }],
          },
        })
        send({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: [turn.failAfterWork ?? scenario.failAfterWork],
          user_message_uuid: userUuid,
        })
        return
      }
      const answer = turn.answer ?? scenario.answer ?? sessionAnswer ?? 'Done.'
      send({
        type: 'assistant',
        message: {
          id: `msg_${msgSeq++}`,
          role: 'assistant',
          content: [{ type: 'text', text: answer }],
        },
      })
      send({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: answer,
        user_message_uuid: userUuid,
      })
    }
  } catch (error) {
    if (!interrupted) {
      send({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: [error instanceof Error ? error.message : String(error)],
        user_message_uuid: userUuid,
      })
    }
  } finally {
    running = false
    save()
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return }

  if (msg.type === 'control_response') {
    const res = msg.response
    const entry = pending.get(res.request_id)
    if (!entry) return
    pending.delete(res.request_id)
    if (res.subtype === 'success') entry.resolve(res.response)
    else entry.reject(new Error(res.error ?? 'control request failed'))
    return
  }

  if (msg.type === 'control_request') {
    const req = msg.request
    if (req.subtype === 'initialize') {
      report.appendSystemPrompt = req.appendSystemPrompt
      save()
      send({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: { commands: [], output_style: 'default', available_output_styles: ['default'] },
        },
      })
      return
    }
    if (req.subtype === 'interrupt') {
      interrupted = true
      report.interrupted = true
      save()
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: msg.request_id, response: { still_queued: [] } },
      })
      send({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] })
      return
    }
    if (req.subtype === 'mcp_status') {
      scenario = readScenario()
      const turn = Array.isArray(scenario.turns) ? (scenario.turns[turnIndex] ?? scenario.turns.at(-1) ?? {}) : scenario
      report.mcpStatusCalls += 1
      save()
      const respond = () => {
        const mcpServers = turn.mcpStatus ?? scenario.mcpStatus ?? turn.mcpServers ?? scenario.mcpServers ?? [{ name: 'superego', status: 'connected', source: 'sdk' }]
        send({
          type: 'control_response',
          response: { subtype: 'success', request_id: msg.request_id, response: { mcpServers } },
        })
      }
      const delay = turn.mcpStatusDelayMs ?? scenario.mcpStatusDelayMs ?? 0
      if (delay > 0) setTimeout(respond, delay)
      else respond()
      return
    }
    if (req.subtype === 'get_context_usage') {
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: msg.request_id, response: { totalTokens: 1200, maxTokens: 200000 } },
      })
      return
    }
    send({
      type: 'control_response',
      response: { subtype: 'success', request_id: msg.request_id, response: {} },
    })
    return
  }

  if (msg.type === 'user') {
    void runTurn(msg.uuid)
  }
})
