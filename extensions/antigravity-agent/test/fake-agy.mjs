// A stand-in for the user's `agy` (v1.5.25, as probed): `--version`, `models`, and `acp`, an ACP v1 server over NDJSON
// stdio that answers as Antigravity would, by what it's told. Its state is a folder's (FAKE_AGY_DIR): signed in while
// `signed-in` is there; its sessions in `sessions.json`, so another process resumes them; every message it gets in
// `log` (JSON lines), for tests to look at. What a turn does is the prompt's first words:
// - "Say hi": a thought, then "Hello there";
// - "Count": which turn of its session this is ("Turn 2 of this session");
// - "Run": a command (`cat notes.txt`) it asks permission for: run when allowed, not when denied;
// - "Edit": an edit of notes.txt, with its diff;
// - "Wait": "Working on it", then nothing until it's cancelled;
// - "Slow": "Slow done", in a while;
// - "Crash": says why on stderr and exits;
// - "Image": how many images it got;
// - "McpList": lists tools from the session's MCP server;
// - "McpCall <name> <json>": invokes a tool on the session's MCP server;
// - "McpConcurrent": invokes 3 concurrent tool calls on the session's MCP server;
// - "McpWait": starts a slow MCP tool call and sends notifications/cancelled when session/cancel arrives.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.env.FAKE_AGY_DIR
const signedIn = () => existsSync(join(dir, 'signed-in'))
const log = (entry) => appendFileSync(join(dir, 'log'), `${JSON.stringify(entry)}\n`)
const MODELS = [
  ['gemini-4-neon-low', 'Gemini 4 Neon (Low)'], ['gemini-4-neon-high', 'Gemini 4 Neon (High)'],
  ['gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)'], ['gemini-4-hydrogen-xhigh', 'Gemini 4 Hydrogen (XHigh)'],
  ['gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)'], ['gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)'],
  ['orchestrator', 'Orchestrator'],
]

const [command, ...rest] = process.argv.slice(2)
const skipPermissions = rest.includes('--dangerously-skip-permissions')
const VALID_MODES = new Set(['default', 'accept-edits', 'auto', 'plan'])
log({ argv: [command, ...rest] })
if (command === '--version') { console.log('1.5.25'); process.exit(0) }
if (command === 'models') {
  if (!signedIn()) { console.error('Please sign in to view available models. Run agy to sign in.'); process.exit(1) }
  console.log('Fetching available models...')
  for (const [id, name] of MODELS) console.log(`${id}\t${name}`)
  process.exit(0)
}
if (command !== 'acp') { console.error(`unknown command ${command}`); process.exit(2) }

// ── ACP ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const sessionsFile = join(dir, 'sessions.json')
const sessions = () => existsSync(sessionsFile) ? JSON.parse(readFileSync(sessionsFile, 'utf8')) : {}
const saveSession = (id, session) => writeFileSync(sessionsFile, JSON.stringify({ ...sessions(), [id]: session }))
/** The sessions this process has loaded, with their options. */
const loaded = new Map()
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const update = (sessionId, update) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
let asked = 0
const answers = new Map()
/** Ask the client something: its answer. */
const ask = (method, params) => new Promise((resolve) => { const id = String(++asked); answers.set(id, resolve); send({ jsonrpc: '2.0', id, method, params }) })
/** The turn of each session going on: what cancels it. */
const cancels = new Map()
/** Active MCP stdio clients per sessionId, keyed by server name. */
const mcpClients = new Map()

function closeSessionMcp(sessionId) {
  const map = mcpClients.get(sessionId)
  if (!map) return
  for (const client of map.values()) client.close()
  mcpClients.delete(sessionId)
}

function mcpClientFor(sessionId, serverName) {
  const map = mcpClients.get(sessionId)
  if (!map || map.size === 0) return undefined
  if (serverName) return map.get(serverName)
  return map.get('superego') ?? map.values().next().value
}

function spawnMcpClient(cfg) {
  const env = { ...process.env }
  for (const entry of cfg.env ?? []) env[entry.name] = entry.value
  const child = spawn(cfg.command, cfg.args ?? [], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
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
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }))
        else p.resolve(msg.result)
      }
    }
  })
  const request = (method, params) => {
    const id = ++nextId
    const promise = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      write({ jsonrpc: '2.0', id, method, params })
    })
    return { id, promise }
  }
  const notify = (method, params) => write({ jsonrpc: '2.0', method, params })
  const close = () => {
    for (const p of pending.values()) p.reject(new Error('MCP client closed'))
    pending.clear()
    child.stdin.end()
    child.kill('SIGTERM')
  }
  return { child, request, notify, close }
}

async function connectMcp(sessionId, mcpServers) {
  closeSessionMcp(sessionId)
  if (existsSync(join(dir, 'skip-mcp'))) return
  const stdioServers = (mcpServers ?? []).filter((s) => s && typeof s.command === 'string')
  if (!stdioServers.length) return
  const map = new Map()
  mcpClients.set(sessionId, map)
  for (const cfg of stdioServers) {
    const client = spawnMcpClient(cfg)
    map.set(cfg.name ?? `server-${map.size}`, client)
    await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake-agy', version: '1.5.25' } }).promise
    client.notify('notifications/initialized', {})
    await client.request('tools/list', {}).promise
  }
}

function closeAllMcp() {
  for (const map of mcpClients.values()) for (const client of map.values()) client.close()
  mcpClients.clear()
}

function configOptions(config) {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: config.model, options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
    { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: config.thought_level, options: ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, name: value })) },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: config.mode, options: ['default', 'accept-edits', 'auto', 'plan'].map((value) => ({ value, name: value })) },
  ]
}
const opened = (sessionId, config) => {
  loaded.set(sessionId, config)
  return { sessionId, configOptions: configOptions(config), _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'free-tier' } } } }
}
const AUTH = { code: -32000, message: 'Authentication required' }

async function prompt(sessionId, blocks) {
  const text = blocks.find((b) => b.type === 'text')?.text ?? ''
  const stored = sessions()[sessionId] ?? { prompts: 0 }
  stored.prompts++
  saveSession(sessionId, stored)
  const cancelled = new Promise((resolve) => cancels.set(sessionId, resolve))
  const say = (chunk) => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } })
  const usage = { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, cachedWriteTokens: 0, thoughtTokens: 5, totalTokens: 175 }
  if (text.startsWith('Quiet')) {
    say(`Quiet turn ${stored.prompts}`)
    return { stopReason: 'end_turn', usage }
  }
  update(sessionId, { sessionUpdate: 'session_info_update', title: 'A fake session' })
  if (text.startsWith('Say hi')) {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking it over' } })
    say('Hello')
    say(' there')
  } else if (text.startsWith('Count')) {
    say(`Turn ${stored.prompts} of this session`)
  } else if (text.startsWith('Image')) {
    say(`Got ${blocks.filter((b) => b.type === 'image').length} images`)
  } else if (text.startsWith('Run')) {
    const forcePrompt = text.startsWith('RunForcePrompt')
    const call = { toolCallId: 'call_run', name: 'run_command', args: { CommandLine: 'cat notes.txt' }, kind: 'execute', title: 'cat notes.txt', rawInput: { CommandLine: 'cat notes.txt' } }
    update(sessionId, { sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
    if (skipPermissions && !forcePrompt) {
      update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'completed', rawOutput: { output: 'hello world\n', exit_code: 0 }, content: [{ type: 'content', content: { type: 'text', text: 'Command output:\nhello world\n' } }] })
      say('Ran it (skipped)')
    } else {
      update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'pending' })
      const answer = await ask('session/request_permission', {
        sessionId, toolCall: { sessionUpdate: 'tool_call', ...call, status: 'pending' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow cat', kind: 'allow_always' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
      })
      const outcome = answer.result?.outcome
      if (outcome?.outcome === 'cancelled') { await cancelled; return { stopReason: 'cancelled' } }
      if (outcome?.optionId === 'deny') {
        update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'The user denied this' } }] })
        say("Didn't run it")
      } else {
        update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'completed', rawOutput: { output: 'hello world\n', exit_code: 0 }, content: [{ type: 'content', content: { type: 'text', text: 'Command output:\nhello world\n' } }] })
        say(`Ran it (${outcome?.optionId})`)
      }
    }
  } else if (text.startsWith('Edit')) {
    const call = { toolCallId: 'call_edit', name: 'edit_file', args: { Path: '/work/notes.txt', Target: 'hello', Replacement: 'goodbye' }, kind: 'edit', title: 'File notes.txt', locations: [{ path: '/work/notes.txt' }] }
    update(sessionId, { sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
    update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'completed', rawOutput: {}, content: [{ type: 'diff', path: '/work/notes.txt', oldText: 'one\nhello world\nthree\n', newText: 'one\ngoodbye world\nthree\n' }] })
    say('Edited')
  } else if (text.startsWith('Wait')) {
    say('Working on it')
    await cancelled
    return { stopReason: 'cancelled' }
  } else if (text.startsWith('Slow')) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    say('Slow done')
  } else if (text.startsWith('McpList')) {
    const serverName = text.slice('McpList'.length).trim() || undefined
    const client = mcpClientFor(sessionId, serverName)
    if (!client) say('NO_MCP')
    else {
      const listed = await client.request('tools/list', {}).promise
      say(`TOOLS:${listed.tools.map((t) => t.name).join(',')}`)
    }
  } else if (text.startsWith('McpCall ')) {
    const client = mcpClientFor(sessionId)
    if (!client) say('NO_MCP')
    else {
      const rest = text.slice('McpCall '.length)
      const sp = rest.indexOf(' ')
      const name = sp < 0 ? rest : rest.slice(0, sp)
      const args = sp < 0 ? {} : JSON.parse(rest.slice(sp + 1))
      try {
        const res = await client.request('tools/call', { name, arguments: args }).promise
        const txt = (res.content ?? []).map((c) => c.text ?? '').join('')
        say(res.isError ? `TOOL_ERR:${txt}` : `TOOL_OK:${txt}`)
      } catch (err) {
        say(`RPC_ERR:${err.message}`)
      }
    }
  } else if (text.startsWith('McpConcurrent')) {
    const client = mcpClientFor(sessionId)
    if (!client) say('NO_MCP')
    else {
      const results = await Promise.all([1, 2, 3].map((n) =>
        client.request('tools/call', { name: 'echo', arguments: { n } }).promise.then((r) => r.content[0]?.text ?? '')
      ))
      say(`CONCURRENT:${results.join('|')}`)
    }
  } else if (text.startsWith('McpSteps ')) {
    const defaultClient = mcpClientFor(sessionId)
    if (!defaultClient) say('NO_MCP')
    else {
      const steps = JSON.parse(text.slice('McpSteps '.length))
      const listed = await defaultClient.request('tools/list', {}).promise
      const results = []
      let stepIdx = 0
      for (const step of steps) {
        const serverName = step.server ?? 'superego'
        const client = mcpClientFor(sessionId, step.server) ?? defaultClient
        const callId = step.id ?? `mcp_step_${++stepIdx}`
        const acpName = step.acpName ?? `mcp_${serverName}_${step.name}`
        const call = {
          toolCallId: callId,
          name: acpName,
          ...(step.acpArgs !== undefined ? (step.acpArgs === null ? {} : { args: step.acpArgs }) : { args: step.arguments ?? {} }),
          ...(step.kind ? { kind: step.kind } : {}),
          title: step.title ?? acpName,
          ...(step.acpRawInput !== undefined ? (step.acpRawInput === null ? {} : { rawInput: step.acpRawInput }) : { rawInput: step.arguments ?? {} }),
        }
        if (step.emitAcp !== false && !step.emitAcpAfterMcp && step.lateAcpMs === undefined) {
          update(sessionId, { sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
        }
        if (step.lateRawInput) {
          call.rawInput = step.lateRawInput
          update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, rawInput: step.lateRawInput, status: 'in_progress' })
        }
        if (step.requirePermission && (!skipPermissions || step.forcePermission)) {
          update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'pending' })
          const answer = await ask('session/request_permission', {
            sessionId,
            toolCall: { sessionUpdate: 'tool_call', ...call, status: 'pending' },
            options: step.permissionOptions ?? [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          })
          const outcome = answer.result?.outcome
          if (outcome?.outcome === 'cancelled') { await cancelled; return { stopReason: 'cancelled' } }
          if (outcome?.optionId === 'deny') {
            update(sessionId, {
              sessionUpdate: 'tool_call_update',
              ...call,
              status: 'failed',
              content: [{ type: 'content', content: { type: 'text', text: 'The user denied this' } }],
            })
            results.push({ id: callId, name: step.name, denied: true })
            continue
          }
        }
        if (step.skipMcpCall) {
          results.push({ id: callId, name: step.name, result: { content: [{ type: 'text', text: 'skipped' }] } })
          update(sessionId, { sessionUpdate: 'tool_call_update', ...call, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'skipped' } }] })
          continue
        }
        const rpc = client.request('tools/call', {
          name: step.name,
          arguments: step.arguments ?? {},
          ...(step.passMetaId ? { _meta: { toolCallId: callId } } : {}),
        })
        // ACP lagging MCP: the step's `sayBefore` and `tool_call` reach the client in one read, after the MCP request.
        if (typeof step.lateAcpMs === 'number') {
          setTimeout(() => {
            const updates = [
              ...(step.sayBefore ? [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.sayBefore } }] : []),
              { sessionUpdate: 'tool_call', ...call, status: 'in_progress' },
            ]
            process.stdout.write(updates.map((u) => `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } })}\n`).join(''))
          }, step.lateAcpMs)
        }
        let cancelTimer
        if (typeof step.cancelAfterMs === 'number') {
          cancelTimer = setTimeout(() => {
            client.notify('notifications/cancelled', { requestId: rpc.id, reason: 'Step cancelled' })
          }, step.cancelAfterMs)
        }
        let stoppedTurn = false
        const onTurnCancel = cancelled.then(() => {
          stoppedTurn = true
          client.notify('notifications/cancelled', { requestId: rpc.id, reason: 'Session cancelled' })
        })
        try {
          const res = await Promise.race([rpc.promise, onTurnCancel.then(() => undefined)])
          clearTimeout(cancelTimer)
          if (stoppedTurn) {
            await rpc.promise.catch(() => {})
            return { stopReason: 'cancelled' }
          }
          results.push({ id: callId, name: step.name, result: res })
          if (step.emitAcp !== false) {
            if (step.emitAcpAfterMcp) {
              update(sessionId, { sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
            }
            const textOut = (res.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
            update(sessionId, {
              sessionUpdate: 'tool_call_update',
              ...call,
              status: res.isError ? 'failed' : 'completed',
              content: [{ type: 'content', content: { type: 'text', text: textOut } }],
            })
          }
          if (typeof step.sayAfter === 'string' && step.sayAfter) say(step.sayAfter)
        } catch (err) {
          clearTimeout(cancelTimer)
          if (stoppedTurn) return { stopReason: 'cancelled' }
          results.push({ id: callId, name: step.name, rpcError: err.message })
          if (step.emitAcp !== false) {
            update(sessionId, {
              sessionUpdate: 'tool_call_update',
              ...call,
              status: 'failed',
              content: [{ type: 'content', content: { type: 'text', text: err.message } }],
            })
          }
        }
      }
      writeFileSync(join(dir, 'mcp-report.json'), JSON.stringify({ tools: listed.tools.map((t) => t.name), results }))
      say(`STEPS_DONE:${results.length}`)
    }
  } else if (text.startsWith('McpParallel ')) {
    const client = mcpClientFor(sessionId)
    if (!client) say('NO_MCP')
    else {
      const steps = JSON.parse(text.slice('McpParallel '.length))
      const listed = await client.request('tools/list', {}).promise
      const results = []
      const calls = steps.map((step, i) => {
        const callId = step.id ?? `mcp_par_${i + 1}`
        const call = {
          toolCallId: callId,
          name: step.acpName ?? 'call_mcp_tool',
          ...(step.kind ? { kind: step.kind } : {}),
          title: step.title ?? `MCP Tool ${step.name}`,
          rawInput: step.acpRawInput ?? { serverName: 'superego', toolName: step.name, arguments: step.arguments ?? {} },
        }
        update(sessionId, { sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
        return { step, callId, call }
      })
      await Promise.all(calls.map(async ({ step, callId, call }) => {
        const res = await client.request('tools/call', { name: step.name, arguments: step.arguments ?? {} }).promise
        results.push({ id: callId, name: step.name, result: res })
        const textOut = (res.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
        update(sessionId, {
          sessionUpdate: 'tool_call_update',
          ...call,
          status: res.isError ? 'failed' : 'completed',
          content: [{ type: 'content', content: { type: 'text', text: textOut } }],
        })
      }))
      writeFileSync(join(dir, 'mcp-report.json'), JSON.stringify({ tools: listed.tools.map((t) => t.name), results }))
      say(`MCP_PARALLEL_DONE:${results.length}`)
    }
  } else if (text.startsWith('McpWait')) {
    const client = mcpClientFor(sessionId)
    if (!client) { await cancelled; return { stopReason: 'cancelled' } }
    const call = client.request('tools/call', { name: 'slow', arguments: {} })
    say('Waiting on MCP tool')
    await cancelled
    client.notify('notifications/cancelled', { requestId: call.id, reason: 'Session cancelled' })
    await call.promise.catch(() => {})
    return { stopReason: 'cancelled' }
  } else if (text.startsWith('Crash')) {
    console.error('boom: something broke')
    process.exit(3)
  } else say('OK')
  update(sessionId, { sessionUpdate: 'usage_update', used: 1234, size: 1048576 })
  return { stopReason: 'end_turn', usage }
}

async function handle(message) {
  const { id, method, params } = message
  const reply = (result) => send({ jsonrpc: '2.0', id, result })
  const error = (e) => send({ jsonrpc: '2.0', id, error: e })
  switch (method) {
    case 'initialize': {
      if (existsSync(join(dir, 'hang-initialize'))) return
      const failInitOnce = join(dir, 'fail-init-once')
      if (existsSync(failInitOnce)) {
        rmSync(failInitOnce, { force: true })
        console.error('init failed once')
        process.exit(5)
      }
      const noAppend = existsSync(join(dir, 'no-prompt-append'))
      return reply({
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.25' },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          ...(noAppend ? {} : { _meta: { antigravity: { tier: true, systemPrompt: { append: true } } } }),
        },
        authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
      })
    }
    case 'session/new': {
      if (existsSync(join(dir, 'hang-new'))) return
      if (!signedIn()) return error(AUTH)
      const sessionId = `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      saveSession(sessionId, { prompts: 0 })
      await connectMcp(sessionId, params.mcpServers)
      return reply(opened(sessionId, { model: 'gemini-4-hydrogen', thought_level: 'high', mode: 'default' }))
    }
    case 'session/resume': {
      if (existsSync(join(dir, 'hang-resume'))) return
      if (!signedIn()) return error(AUTH)
      const failOnce = join(dir, 'fail-resume-once')
      if (existsSync(failOnce)) {
        rmSync(failOnce, { force: true })
        console.error('transient transport drop on resume')
        process.exit(4)
      }
      if (!sessions()[params.sessionId]) return error({ code: -32603, message: `Failed to read session ${params.sessionId}; retry, or load it with session/load` })
      await connectMcp(params.sessionId, params.mcpServers)
      return reply(opened(params.sessionId, { model: 'gemini-4-hydrogen', thought_level: 'high', mode: 'default' }))
    }
    case 'session/set_config_option': {
      if (existsSync(join(dir, 'hang-set-config'))) return
      const config = loaded.get(params.sessionId)
      if (!config) return error({ code: -32602, message: 'No such session' })
      if (params.configId === 'mode' && !VALID_MODES.has(params.value)) {
        return error({ code: -32602, message: `Unsupported mode ${params.value}` })
      }
      config[params.configId] = params.value
      update(params.sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(config) })
      return reply({ configOptions: configOptions(config) })
    }
    case 'session/prompt':
      return reply(await prompt(params.sessionId, params.prompt))
    case 'session/cancel':
      return cancels.get(params.sessionId)?.()
    case 'session/close':
      loaded.delete(params.sessionId)
      closeSessionMcp(params.sessionId)
      return reply({})
    default:
      if (id !== undefined) error({ code: -32601, message: `Method not found: ${method}` })
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at)
    buffer = buffer.slice(at + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    log(message)
    if (message.method) void handle(message)
    else answers.get(String(message.id))?.(message)
  }
})
process.stdin.on('end', () => { closeAllMcp(); process.exit(0) })
process.on('SIGTERM', () => { closeAllMcp(); process.exit(0) })
