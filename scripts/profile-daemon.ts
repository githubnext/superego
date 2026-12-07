// Standalone daemon + IPC load profiler: runs the real daemon in-process via openDaemon() + listen() over a Unix
// socket in an isolated temp SUPEREGO_HOME, using the existing `replay:` provider and real SqliteStorage.
//
// Usage:
//   pnpm profile:daemon <out-dir> [scenario...]
//   node scripts/profile-daemon.ts <out-dir> [catalog-scale|multi-stream|transcript-replay|soak-memory ...]
//
// Env:
//   PROFILE_SCALE=1             Scales thread counts / durations / entry counts (e.g. 0.25 for a quick look)
//   PROFILE_SOAK_SECONDS=60     Duration of the soak-memory scenario in seconds
//   PROFILE_TOKENS_PER_SECOND=150  Replay token stream speed
//   PROFILE_KEEP_SNAPSHOTS=1    Keep raw .heapsnapshot files in <out-dir>
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { Session } from 'node:inspector/promises'
import { createConnection, type Server, type Socket } from 'node:net'
import { cpus, tmpdir, totalmem } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { monitorEventLoopDelay, PerformanceObserver, type NodeGCPerformanceDetail } from 'node:perf_hooks'
import { crc32, deflateSync } from 'node:zlib'
import { defineApp, lineSplitter, PROTOCOL_VERSION, RpcPeer, type ThreadInfo } from '../packages/protocol/src/index.ts'
import { listen, openDaemon, type Daemon } from '../packages/daemon/src/index.ts'
import { brief, growth, summarize, type HeapBrief, type HeapGrowthRow, type HeapSummary } from '../app/test/profile/heap.mjs'

// Never hit real model providers even if keys exist in the user's shell.
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_API_KEY', 'SUPEREGO_THREAD']) delete process.env[key]

const ALL_SCENARIOS = ['catalog-scale', 'multi-stream', 'transcript-replay', 'soak-memory'] as const
type ScenarioName = (typeof ALL_SCENARIOS)[number]

const [outArg, ...scenarioArgs] = process.argv.slice(2)
if (!outArg) {
  console.error(`Usage: node scripts/profile-daemon.ts <out-dir> [${ALL_SCENARIOS.join('|')} ...]`)
  process.exit(2)
}
const OUT = resolve(outArg)
mkdirSync(OUT, { recursive: true })

const selected: ScenarioName[] = scenarioArgs.length
  ? scenarioArgs.map((s) => {
    if (!ALL_SCENARIOS.includes(s as ScenarioName)) {
      console.error(`Unknown scenario "${s}". Available: ${ALL_SCENARIOS.join(', ')}`)
      process.exit(2)
    }
    return s as ScenarioName
  })
  : [...ALL_SCENARIOS]

const SCALE = Math.max(0.05, Number(process.env.PROFILE_SCALE || 1))
const SOAK_SECONDS = Math.max(2, Number(process.env.PROFILE_SOAK_SECONDS || Math.round(60 * SCALE)))
const TOKENS_PER_SECOND = Number(process.env.PROFILE_TOKENS_PER_SECOND || 150)
const KEEP_SNAPSHOTS = Boolean(process.env.PROFILE_KEEP_SNAPSHOTS)

const APP = defineApp({ name: 'superego', id: 'superego' })
const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits
const mb = (bytes: number) => round(bytes / 1048576, 1)

// ── Types ────────────────────────────────────────────────────────────────────────────────────────────────────────

type StatSummary = { mean: number; p50: number; p95: number; max: number }
type MethodTraffic = { messages: number; msgsPerSec: number; kb: number; kbPerSec: number }
type CpuProfileSummary = {
  file: string
  ms: number
  idleMs: number
  programMs: number
  gcMs: number
  self: [string, number, number][]
  total: [string, number, number][]
}
type DbSizes = { sqliteKB: number; walKB: number; shmKB: number }

type PhaseMetrics = {
  seconds: number
  cpuPct: { total: number; user: number; system: number }
  rssMB: { start: number; end: number; max: number }
  heapMB: { start: number; end: number; max: number }
  externalMB: { start: number; end: number; max: number }
  eventLoopMs: { p50: number; p95: number; p99: number; max: number }
  gc: { count: number; totalMs: number; maxMs: number; byKind: Record<string, { count: number; totalMs: number }> }
  traffic: {
    totalMsgs: number
    msgsPerSec: number
    totalKB: number
    kbPerSec: number
    byMethod: Record<string, MethodTraffic>
  }
  probes: {
    pingMs: StatSummary & { count: number }
    listMs: StatSummary & { count: number }
  }
  db: { start: DbSizes; end: DbSizes }
  profile?: CpuProfileSummary
  extras?: Record<string, unknown>
}

type Report = {
  startedAt: string
  commit: string
  node: string
  cpu: string
  cores: number
  memoryGB: number
  scale: number
  tokensPerSecond: number
  soakSeconds: number
  scenarios: Record<string, {
    metrics: PhaseMetrics
    details?: Record<string, unknown>
    heap?: {
      start: HeapBrief
      end: HeapBrief
      growth: { byCount: HeapGrowthRow[]; bySize: HeapGrowthRow[] }
    }
  }>
}

// ── Synthetic content & replay turns ─────────────────────────────────────────────────────────────────────────────

let callSeq = 0
const textBlock = (text: string) => ({ type: 'text' as const, text })
const thinkingBlock = (thinking: string) => ({ type: 'thinking' as const, thinking })
const toolCallBlock = (name: string, args: Record<string, unknown>) => ({
  type: 'toolCall' as const, id: `call-${++callSeq}`, name, arguments: args,
})
type ReplayTurn = {
  at: number
  provider: string
  model: string
  thread?: string
  message: {
    content: ReturnType<typeof textBlock | typeof thinkingBlock | typeof toolCallBlock>[]
    stopReason: 'stop' | 'toolUse'
  }
}

const makeTurn = (content: ReplayTurn['message']['content'], thread?: string): ReplayTurn => ({
  at: Date.now(),
  provider: 'replay',
  model: 'replay',
  ...(thread ? { thread } : {}),
  message: { content, stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop' },
})

const PARAGRAPH = 'The daemon processes conversation updates, persists snapshots to SQLite, and broadcasts deltas over Unix sockets to connected clients. '
const CODE_FENCE = (n: number) => `\`\`\`ts
export async function syncBatch${n}(items: readonly Item[]): Promise<number> {
  let processed = 0
  for (const item of items) {
    if (item.ready) processed += await flush(item)
  }
  return processed
}
\`\`\``

const longMarkdown = (n: number) => `## Analysis step ${n}

${PARAGRAPH.repeat(3)}

- **Catalog fanout**: rebuilds the thread list for each watcher on microtask notifications.
- **Streaming deltas**: emits Chord ops for each token chunk and tool result.
- **Persistence**: commits entries and metadata through SQLite WAL mode.

${CODE_FENCE(n)}

${PARAGRAPH.repeat(2)}`

/** Deterministic PNG bytes of `width`x`height` with a gradient. */
function makePng(width: number, height: number, hue: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = (Math.floor(x * 255 / width) + hue) & 255
      raw[row + 2 + x * 3] = (Math.floor(y * 255 / height) + hue) & 255
      raw[row + 3 + x * 3] = (hue * 3) & 255
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length, 0)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body) >>> 0, 0)
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

async function seedProject(projectDir: string) {
  mkdirSync(join(projectDir, 'src'), { recursive: true })
  mkdirSync(join(projectDir, 'shots'), { recursive: true })
  await writeFile(join(projectDir, 'README.md'), '# Profile Project\n\nSynthetic project for daemon load profiling.\n')
  for (let i = 0; i < 12; i++) {
    await writeFile(join(projectDir, `src/mod${i}.ts`), `export function work${i}(x: number) {\n  return x * ${i + 1}\n}\n`)
  }
  await writeFile(join(projectDir, 'shots/one.png'), makePng(800, 500, 20))
  await writeFile(join(projectDir, 'shots/two.png'), makePng(640, 640, 110))
  await writeFile(join(projectDir, 'shots/three.png'), makePng(1000, 600, 200))
}

// ── Metered client sockets (zero overhead in daemon code) ────────────────────────────────────────────────────────

type TrafficCounter = {
  record(method: string, bytes: number): void
  snapshot(): PhaseMetrics['traffic']
  reset(): void
}

function createTrafficCounter(): TrafficCounter {
  let counts = new Map<string, { messages: number; bytes: number }>()
  let startedAt = performance.now()
  return {
    record(method, bytes) {
      const entry = counts.get(method) ?? { messages: 0, bytes: 0 }
      entry.messages++
      entry.bytes += bytes
      counts.set(method, entry)
    },
    reset() {
      counts = new Map()
      startedAt = performance.now()
    },
    snapshot() {
      const secs = Math.max(0.001, (performance.now() - startedAt) / 1000)
      let totalMsgs = 0
      let totalBytes = 0
      const byMethod: Record<string, MethodTraffic> = {}
      const entries = [...counts.entries()].sort((a, b) => b[1].bytes - a[1].bytes)
      for (const [method, { messages, bytes }] of entries) {
        totalMsgs += messages
        totalBytes += bytes
        byMethod[method] = {
          messages,
          msgsPerSec: round(messages / secs, 1),
          kb: round(bytes / 1024, 1),
          kbPerSec: round(bytes / 1024 / secs, 1),
        }
      }
      return {
        totalMsgs,
        msgsPerSec: round(totalMsgs / secs, 1),
        totalKB: round(totalBytes / 1024, 1),
        kbPerSec: round(totalBytes / 1024 / secs, 1),
        byMethod,
      }
    },
  }
}

type MeteredClient = {
  peer: RpcPeer
  socket: Socket
  close(): void
}

/** Connects over the real Unix socket and meters every incoming notification line by method + UTF-8 byte length. */
function connectMetered(sockPath: string, traffic: TrafficCounter, label: string): Promise<MeteredClient> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(sockPath)
    socket.once('error', reject)
    socket.once('connect', async () => {
      socket.off('error', reject)
      socket.setEncoding('utf8')
      const peer = new RpcPeer((line) => socket.destroyed || socket.write(line))
      socket.on('drain', () => peer.drain())
      socket.on('data', lineSplitter((line) => {
        // Measure notification lines (have "method", no "id") before passing them to RpcPeer.
        if (line.includes('"method"')) {
          try {
            const parsed = JSON.parse(line) as { method?: unknown; id?: unknown }
            if (typeof parsed.method === 'string' && parsed.id === undefined) {
              traffic.record(parsed.method, Buffer.byteLength(line, 'utf8') + 1)
            }
          } catch { /* ignore malformed */ }
        }
        peer.receive(line)
      }))
      socket.on('error', () => {})
      socket.on('close', () => peer.close())
      try {
        await peer.call('hello', { client: 'profile-client', label, version: PROTOCOL_VERSION })
        resolve({ peer, socket, close: () => { peer.close(); socket.destroy() } })
      } catch (err) {
        socket.destroy()
        reject(err)
      }
    })
  })
}

// ── Inspector, GC, Event Loop, DB & Phase Runner ─────────────────────────────────────────────────────────────────

const session = new Session()
session.connect()
await session.post('Profiler.enable')
await session.post('Profiler.setSamplingInterval', { interval: 1000 })
await session.post('HeapProfiler.enable')

const GC_KINDS: Record<number, string> = {
  1: 'scavenge',
  2: 'mark-sweep-compact',
  4: 'incremental',
  8: 'weak-cb',
}

type GcBucket = { count: number; totalMs: number; maxMs: number; byKind: Record<string, { count: number; totalMs: number }> }
let activeGc: GcBucket = { count: 0, totalMs: 0, maxMs: 0, byKind: {} }
const gcObserver = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    const dur = entry.duration
    activeGc.count++
    activeGc.totalMs += dur
    if (dur > activeGc.maxMs) activeGc.maxMs = dur
    const kindNum = ((entry as { detail?: NodeGCPerformanceDetail }).detail)?.kind ?? 0
    const kind = GC_KINDS[kindNum] ?? `kind-${kindNum}`
    const bucket = activeGc.byKind[kind] ?? (activeGc.byKind[kind] = { count: 0, totalMs: 0 })
    bucket.count++
    bucket.totalMs += dur
  }
})
gcObserver.observe({ entryTypes: ['gc'] })

function statSummary(values: number[]): StatSummary {
  if (!values.length) return { mean: 0, p50: 0, p95: 0, max: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  return {
    mean: round(values.reduce((a, b) => a + b, 0) / values.length, 2),
    p50: round(at(0.5), 2),
    p95: round(at(0.95), 2),
    max: round(at(1), 2),
  }
}

function dbSizes(dataDir: string): DbSizes {
  const sizeOf = (file: string) => {
    try { return round(statSync(join(dataDir, file)).size / 1024, 1) } catch { return 0 }
  }
  return {
    sqliteKB: sizeOf('superego.sqlite'),
    walKB: sizeOf('superego.sqlite-wal'),
    shmKB: sizeOf('superego.sqlite-shm'),
  }
}

type RawCpuProfile = {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]
  samples?: number[]
  timeDeltas?: number[]
}

/** Same hot-function aggregation style as app/test/profile.mjs. */
function hotFunctions(profile: RawCpuProfile) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const parent = new Map<number, number>()
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const keyOf = (node: RawCpuProfile['nodes'][number]) => {
    const { functionName, url, lineNumber } = node.callFrame
    return `${functionName || '(anonymous)'}${url ? ` ${basename(url)}:${lineNumber + 1}` : ''}`
  }
  const self = new Map<string, number>()
  const total = new Map<string, number>()
  let all = 0
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  samples.forEach((id, i) => {
    const ms = (deltas[i] ?? 0) / 1000
    all += ms
    const node = byId.get(id)
    if (!node) return
    const selfKey = keyOf(node)
    self.set(selfKey, (self.get(selfKey) ?? 0) + ms)
    const seen = new Set<string>()
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const n = byId.get(at)
      if (!n) break
      const key = keyOf(n)
      if (seen.has(key)) continue
      seen.add(key)
      total.set(key, (total.get(key) ?? 0) + ms)
    }
  })
  const denom = Math.max(0.001, all)
  const top = (map: Map<string, number>, n: number): [string, number, number][] =>
    [...map]
      .filter(([key]) => !['(root)', '(idle)', '(program)'].includes(key))
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([key, ms]) => [key, round(ms, 1), round(ms / denom * 100, 1)])
  return {
    ms: round(all, 1),
    idleMs: round(self.get('(idle)') ?? 0, 1),
    programMs: round(self.get('(program)') ?? 0, 1),
    gcMs: round(self.get('(garbage collector)') ?? 0, 1),
    self: top(self, 25),
    total: top(total, 40),
  }
}

async function takeHeapSnapshot(label: string): Promise<HeapSummary> {
  await session.post('HeapProfiler.collectGarbage')
  await tick(50)
  await session.post('HeapProfiler.collectGarbage')
  const chunks: string[] = []
  const onChunk = (evt: { params: { chunk: string } }) => { chunks.push(evt.params.chunk) }
  session.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
  await session.post('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  session.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
  const raw = chunks.join('')
  if (KEEP_SNAPSHOTS) writeFileSync(join(OUT, `${label}.heapsnapshot`), raw)
  return summarize(JSON.parse(raw))
}

async function measurePhase(
  name: string,
  {
    dataDir,
    traffic,
    probePeer,
    profileCpu = true,
    run,
  }: {
    dataDir: string
    traffic: TrafficCounter
    probePeer: RpcPeer
    profileCpu?: boolean
    run: () => Promise<Record<string, unknown> | void>
  },
): Promise<PhaseMetrics> {
  const eld = monitorEventLoopDelay({ resolution: 10 })
  eld.enable()
  activeGc = { count: 0, totalMs: 0, maxMs: 0, byKind: {} }
  traffic.reset()

  const startDb = dbSizes(dataDir)
  const memStart = process.memoryUsage()
  let maxRss = memStart.rss
  let maxHeap = memStart.heapUsed
  let maxExternal = memStart.external
  const cpuStart = process.cpuUsage()
  const startedAt = performance.now()

  const pingSamples: number[] = []
  const listSamples: number[] = []
  let stopping = false

  const memTimer = setInterval(() => {
    const m = process.memoryUsage()
    if (m.rss > maxRss) maxRss = m.rss
    if (m.heapUsed > maxHeap) maxHeap = m.heapUsed
    if (m.external > maxExternal) maxExternal = m.external
  }, 250)

  // Concurrent probe loop: ping + thread.list every 250ms while load runs.
  let probeInFlight = false
  const probeTimer = setInterval(() => {
    if (stopping || probeInFlight || probePeer.closed) return
    probeInFlight = true
    void (async () => {
      try {
        const t0 = performance.now()
        await probePeer.call('ping', {})
        pingSamples.push(performance.now() - t0)
        if (!stopping && !probePeer.closed) {
          const t1 = performance.now()
          await probePeer.call('thread.list', {})
          listSamples.push(performance.now() - t1)
        }
      } catch { /* ignore if closing */ } finally {
        probeInFlight = false
      }
    })()
  }, 250)
  probeTimer.unref?.()
  memTimer.unref?.()

  if (profileCpu) await session.post('Profiler.start')
  let extras: Record<string, unknown> | undefined
  try {
    const result = await run()
    if (result) extras = result
  } finally {
    stopping = true
    clearInterval(probeTimer)
    clearInterval(memTimer)
  }

  let profile: CpuProfileSummary | undefined
  if (profileCpu) {
    const { profile: rawProfile } = await session.post('Profiler.stop')
    const file = `${name}.cpuprofile`
    writeFileSync(join(OUT, file), JSON.stringify(rawProfile))
    profile = { file, ...hotFunctions(rawProfile as RawCpuProfile) }
  }

  const wallMs = Math.max(1, performance.now() - startedAt)
  const wallSec = wallMs / 1000
  const cpuDelta = process.cpuUsage(cpuStart)
  const memEnd = process.memoryUsage()
  if (memEnd.rss > maxRss) maxRss = memEnd.rss
  if (memEnd.heapUsed > maxHeap) maxHeap = memEnd.heapUsed
  if (memEnd.external > maxExternal) maxExternal = memEnd.external
  const endDb = dbSizes(dataDir)
  eld.disable()

  const gcByKind: Record<string, { count: number; totalMs: number }> = {}
  for (const [k, v] of Object.entries(activeGc.byKind)) {
    gcByKind[k] = { count: v.count, totalMs: round(v.totalMs, 1) }
  }

  return {
    seconds: round(wallSec, 2),
    cpuPct: {
      total: round(((cpuDelta.user + cpuDelta.system) / 1000 / wallMs) * 100, 1),
      user: round((cpuDelta.user / 1000 / wallMs) * 100, 1),
      system: round((cpuDelta.system / 1000 / wallMs) * 100, 1),
    },
    rssMB: { start: mb(memStart.rss), end: mb(memEnd.rss), max: mb(maxRss) },
    heapMB: { start: mb(memStart.heapUsed), end: mb(memEnd.heapUsed), max: mb(maxHeap) },
    externalMB: { start: mb(memStart.external), end: mb(memEnd.external), max: mb(maxExternal) },
    eventLoopMs: {
      p50: round(eld.percentile(50) / 1e6, 2),
      p95: round(eld.percentile(95) / 1e6, 2),
      p99: round(eld.percentile(99) / 1e6, 2),
      max: round(eld.max / 1e6, 2),
    },
    gc: {
      count: activeGc.count,
      totalMs: round(activeGc.totalMs, 1),
      maxMs: round(activeGc.maxMs, 1),
      byKind: gcByKind,
    },
    traffic: traffic.snapshot(),
    probes: {
      pingMs: { ...statSummary(pingSamples), count: pingSamples.length },
      listMs: { ...statSummary(listSamples), count: listSamples.length },
    },
    db: { start: startDb, end: endDb },
    ...(profile ? { profile } : {}),
    ...(extras ? { extras } : {}),
  }
}

// ── Isolated daemon environment helper ───────────────────────────────────────────────────────────────────────────

type Env = {
  home: string
  dataDir: string
  projectDir: string
  sockPath: string
  daemon: Daemon
  server: Server
  traffic: TrafficCounter
  clients: MeteredClient[]
  connect(label: string): Promise<MeteredClient>
  close(): Promise<void>
}

async function startEnv(name: string, turns: ReplayTurn[]): Promise<Env> {
  const home = await mkdtemp(join(tmpdir(), `superego-prof-${name}-`))
  const dataDir = join(home, 'data')
  const projectDir = join(home, 'project')
  const agentsDir = join(home, 'agents')
  const sockPath = join(home, 'superego.sock')
  const turnsPath = join(home, 'turns.jsonl')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(agentsDir, { recursive: true })
  await seedProject(projectDir)
  await writeFile(turnsPath, turns.map((t) => JSON.stringify(t)).join('\n') + '\n')

  process.env.SUPEREGO_HOME = dataDir
  process.env.SUPEREGO_MODEL = `replay:${turnsPath}`
  process.env.SUPEREGO_REPLAY_SPEED = String(TOKENS_PER_SECOND)
  process.env.SUPEREGO_SECRETS = 'file'

  const daemon = await openDaemon({
    app: APP,
    dataDir,
    defaultCwd: projectDir,
    agentsDir,
    secrets: 'file',
    loadAll: true,
  })
  const server = await listen(daemon, sockPath)
  const traffic = createTrafficCounter()
  const clients: MeteredClient[] = []

  const connect = async (label: string) => {
    const client = await connectMetered(sockPath, traffic, label)
    clients.push(client)
    return client
  }

  const close = async () => {
    for (const c of clients) c.close()
    await new Promise<void>((r) => server.close(() => r()))
    await daemon.close()
    await rm(home, { recursive: true, force: true })
  }

  return { home, dataDir, projectDir, sockPath, daemon, server, traffic, clients, connect, close }
}

async function waitDone(peer: RpcPeer, threadId: string, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await peer.call<{ thread: ThreadInfo; answer: string | null }>('thread.read', { thread: threadId, wait: true })
    if (res.thread.status.state !== 'working') return res
    await tick(100)
  }
  throw new Error(`Timed out waiting for thread ${threadId}`)
}

// ── Scenario 1: catalog-scale ────────────────────────────────────────────────────────────────────────────────────

async function runCatalogScale() {
  const archivedCount = Math.max(10, Math.round(200 * SCALE))
  const activeCount = Math.max(5, Math.round(25 * SCALE))
  const streamRounds = Math.max(2, Math.round(5 * SCALE))
  console.log(`profile-daemon: catalog-scale (archived=${archivedCount}, active=${activeCount}, streamRounds=${streamRounds})...`)

  const streamTurns: ReplayTurn[] = []
  for (let i = 0; i < streamRounds; i++) {
    streamTurns.push(makeTurn([
      thinkingBlock(`Catalog-scale streaming turn ${i}. ${PARAGRAPH}`),
      textBlock(longMarkdown(i)),
      toolCallBlock('read', { path: `src/mod${i % 12}.ts` }),
      toolCallBlock('bash', { command: `echo "catalog step ${i}"` }),
    ], 'CATALOG-STREAM'))
  }
  streamTurns.push(makeTurn([textBlock(longMarkdown(99))], 'CATALOG-STREAM'))

  const env = await startEnv('catalog-scale', streamTurns)
  try {
    const admin = await env.connect('admin')
    // Seed archived + active threads.
    for (let i = 0; i < archivedCount; i++) {
      const t = await admin.peer.call<ThreadInfo>('thread.start', { title: `Archived thread ${i}`, cwd: env.projectDir })
      await admin.peer.call('thread.archive', { thread: t.id })
    }
    const activeIds: string[] = []
    for (let i = 0; i < activeCount; i++) {
      const t = await admin.peer.call<ThreadInfo>('thread.start', { title: `Active thread ${i}`, cwd: env.projectDir })
      activeIds.push(t.id)
    }

    // Restart daemon against the same SQLite DB to measure cold startup + first-list latency.
    admin.close()
    await new Promise<void>((r) => env.server.close(() => r()))
    await env.daemon.close()

    const tRestart = performance.now()
    const daemon2 = await openDaemon({
      app: APP,
      dataDir: env.dataDir,
      defaultCwd: env.projectDir,
      agentsDir: join(env.home, 'agents'),
      secrets: 'file',
      loadAll: true,
    })
    const startupMs = round(performance.now() - tRestart, 1)
    const server2 = await listen(daemon2, env.sockPath)
    env.daemon = daemon2
    env.server = server2
    env.clients.length = 0

    const probe = await env.connect('probe')
    const tList = performance.now()
    const listed = await probe.peer.call<ThreadInfo[]>('thread.list', {})
    const firstListMs = round(performance.now() - tList, 1)

    // Connect 3 threads.watch clients (simulating main + 2 windows).
    const watchers = await Promise.all([1, 2, 3].map((n) => env.connect(`watcher-${n}`)))
    for (const w of watchers) await w.peer.call('threads.watch', {})

    const streamThreadId = activeIds[0]!
    const metrics = await measurePhase('catalog-scale', {
      dataDir: env.dataDir,
      traffic: env.traffic,
      probePeer: probe.peer,
      run: async () => {
        await probe.peer.call('thread.send', { thread: streamThreadId, text: 'CATALOG-STREAM: run analysis' })
        await waitDone(probe.peer, streamThreadId)
      },
    })

    const details = { archivedCount, activeCount, listedCount: listed.length, startupMs, firstListMs }
    console.log(`  catalog-scale: ${metrics.seconds}s, CPU ${metrics.cpuPct.total}%, EL p95 ${metrics.eventLoopMs.p95}ms, list p95 ${metrics.probes.listMs.p95}ms, startup ${startupMs}ms, firstList ${firstListMs}ms`)
    return { metrics, details }
  } finally {
    await env.close()
  }
}

// ── Scenario 2: multi-stream ─────────────────────────────────────────────────────────────────────────────────────

async function runMultiStream() {
  const streamCount = Math.max(2, Math.round(5 * SCALE))
  const warmWatches = Math.max(streamCount, Math.round(8 * SCALE))
  const turnsPerThread = Math.max(2, Math.round(4 * SCALE))
  console.log(`profile-daemon: multi-stream (streams=${streamCount}, warmWatches=${warmWatches}, turns/thread=${turnsPerThread})...`)

  const turns: ReplayTurn[] = []
  for (let s = 0; s < streamCount; s++) {
    const tag = `MULTI-${s}`
    for (let r = 0; r < turnsPerThread; r++) {
      turns.push(makeTurn([
        thinkingBlock(`Stream ${s} turn ${r}. ${PARAGRAPH}`),
        textBlock(longMarkdown(s * 10 + r)),
        toolCallBlock('read', { path: `src/mod${(s + r) % 12}.ts` }),
        toolCallBlock('bash', { command: `echo "stream ${s} step ${r}"` }),
      ], tag))
    }
    turns.push(makeTurn([textBlock(`Stream ${s} complete.\n\n${longMarkdown(s)}`)], tag))
  }

  const env = await startEnv('multi-stream', turns)
  try {
    const probe = await env.connect('probe')
    const threadIds: string[] = []
    for (let i = 0; i < warmWatches; i++) {
      const t = await probe.peer.call<ThreadInfo>('thread.start', { title: `Multi stream ${i}`, cwd: env.projectDir })
      threadIds.push(t.id)
    }

    // 3 clients on threads.watch + 8 warm thread.watch subscriptions spread across them.
    const watchers = await Promise.all([1, 2, 3].map((n) => env.connect(`multi-watcher-${n}`)))
    for (const w of watchers) await w.peer.call('threads.watch', {})
    for (let i = 0; i < warmWatches; i++) {
      const w = watchers[i % watchers.length]!
      await w.peer.call('thread.watch', { thread: threadIds[i]! })
    }

    const streamingIds = threadIds.slice(0, streamCount)
    const metrics = await measurePhase('multi-stream', {
      dataDir: env.dataDir,
      traffic: env.traffic,
      probePeer: probe.peer,
      run: async () => {
        await Promise.all(streamingIds.map((id, i) =>
          probe.peer.call('thread.send', { thread: id, text: `MULTI-${i}: start concurrent stream` }),
        ))
        await Promise.all(streamingIds.map((id) => waitDone(probe.peer, id, 180_000)))
      },
    })

    const details = { streamCount, warmWatches, turnsPerThread }
    console.log(`  multi-stream: ${metrics.seconds}s, CPU ${metrics.cpuPct.total}%, EL p95 ${metrics.eventLoopMs.p95}ms, ping p95 ${metrics.probes.pingMs.p95}ms, list p95 ${metrics.probes.listMs.p95}ms, traffic ${metrics.traffic.kbPerSec} KB/s`)
    return { metrics, details }
  } finally {
    await env.close()
  }
}

// ── Scenario 3: transcript-replay ────────────────────────────────────────────────────────────────────────────────

async function runTranscriptReplay() {
  // Each tool-call turn produces 1 assistant message + N toolResult entries.
  // Target ~1,000 entries at SCALE=1: 32 turns × 30 tool calls ≈ 992 entries (+ user + final answer).
  const numTurns = Math.max(4, Math.round(32 * SCALE))
  const callsPerTurn = 30
  console.log(`profile-daemon: transcript-replay (turns=${numTurns}, calls/turn=${callsPerTurn}, ~${numTurns * (callsPerTurn + 1)} entries)...`)

  const turns: ReplayTurn[] = []
  const imagePaths = ['shots/one.png', 'shots/two.png', 'shots/three.png']
  for (let i = 0; i < numTurns; i++) {
    const blocks: ReplayTurn['message']['content'] = [textBlock(`Replay batch ${i}.`)]
    for (let c = 0; c < callsPerTurn; c++) {
      if (c === 0) blocks.push(toolCallBlock('read', { path: imagePaths[i % imagePaths.length]! }))
      else if (c === 1) blocks.push(toolCallBlock('read', { path: `src/mod${(i + c) % 12}.ts` }))
      else blocks.push(toolCallBlock('bash', { command: `echo "entry ${i}-${c}"` }))
    }
    turns.push(makeTurn(blocks, 'REPLAY-LONG'))
  }
  turns.push(makeTurn([textBlock(`All ${numTurns} batches complete.`)], 'REPLAY-LONG'))

  const env = await startEnv('transcript-replay', turns)
  try {
    const admin = await env.connect('replay-admin')
    const created = await admin.peer.call<ThreadInfo>('thread.start', { title: 'Long transcript', cwd: env.projectDir })
    const tSeed = performance.now()
    await admin.peer.call('thread.send', { thread: created.id, text: 'REPLAY-LONG: build long transcript' })
    await waitDone(admin.peer, created.id, 300_000)
    const seedSec = round((performance.now() - tSeed) / 1000, 2)

    const probe = await env.connect('replay-probe')
    let details: Record<string, unknown> = {}

    const metrics = await measurePhase('transcript-replay', {
      dataDir: env.dataDir,
      traffic: env.traffic,
      probePeer: probe.peer,
      run: async () => {
        // 1. Cold thread.watch (repeat 3x on fresh subs to get stable latency + payload size).
        const watchLatencies: number[] = []
        let watchPayloadKB = 0
        let initialEntries: { id: number; model?: { content?: unknown[] }[] }[] = []
        for (let i = 0; i < 3; i++) {
          const t0 = performance.now()
          const res = await admin.peer.call<{ sub: string; value: { entries?: typeof initialEntries } }>('thread.watch', { thread: created.id })
          watchLatencies.push(performance.now() - t0)
          if (i === 0) {
            watchPayloadKB = round(Buffer.byteLength(JSON.stringify(res.value), 'utf8') / 1024, 1)
            initialEntries = res.value.entries ?? []
          }
          await admin.peer.call('unwatch', { sub: res.sub })
        }

        // 2. Page through entire history via thread.history.
        const pageLatencies: number[] = []
        let totalPagedEntries = initialEntries.length
        let historyPayloadKB = 0
        const imageRefs: { entry: number; message: number; block: number }[] = []
        const collectImages = (entries: typeof initialEntries) => {
          for (const e of entries) {
            e.model?.forEach((m, mi) => {
              if (!Array.isArray(m.content)) return
              m.content.forEach((b, bi) => {
                if (b && typeof b === 'object' && (b as { type?: unknown }).type === 'image') {
                  imageRefs.push({ entry: e.id, message: mi, block: bi })
                }
              })
            })
          }
        }
        collectImages(initialEntries)

        let before = initialEntries[0]?.id ?? 0
        let more = before > 0
        while (more && before > 0) {
          const t0 = performance.now()
          const page = await admin.peer.call<{ entries: typeof initialEntries; more: boolean }>('thread.history', {
            thread: created.id, before, limit: 100,
          })
          pageLatencies.push(performance.now() - t0)
          historyPayloadKB += Buffer.byteLength(JSON.stringify(page), 'utf8') / 1024
          totalPagedEntries += page.entries.length
          collectImages(page.entries)
          more = page.more
          before = page.entries[0]?.id ?? 0
        }

        // 3. Read inline images via image.read (thumbnail + full) for up to 12 discovered image blocks.
        const thumbLatencies: number[] = []
        const fullLatencies: number[] = []
        let thumbBytes = 0
        let fullBytes = 0
        for (const ref of imageRefs.slice(0, 12)) {
          const t0 = performance.now()
          const thumb = await admin.peer.call<{ data: string }>('image.read', { thread: created.id, image: ref, thumbnail: true })
          thumbLatencies.push(performance.now() - t0)
          thumbBytes += Buffer.byteLength(thumb.data, 'utf8')

          const t1 = performance.now()
          const full = await admin.peer.call<{ data: string }>('image.read', { thread: created.id, image: ref, thumbnail: false })
          fullLatencies.push(performance.now() - t1)
          fullBytes += Buffer.byteLength(full.data, 'utf8')
        }

        details = {
          seedSec,
          totalEntries: totalPagedEntries,
          initialWindowEntries: initialEntries.length,
          coldWatchMs: statSummary(watchLatencies),
          coldWatchPayloadKB: watchPayloadKB,
          historyPages: pageLatencies.length,
          historyPageMs: statSummary(pageLatencies),
          historyPayloadKB: round(historyPayloadKB, 1),
          inlineImagesFound: imageRefs.length,
          imageReadCount: thumbLatencies.length,
          imageThumbMs: statSummary(thumbLatencies),
          imageThumbKB: round(thumbBytes / 1024, 1),
          imageFullMs: statSummary(fullLatencies),
          imageFullKB: round(fullBytes / 1024, 1),
        }
      },
    })

    console.log(`  transcript-replay: ${details.totalEntries} entries, coldWatch ${JSON.stringify(details.coldWatchMs)} (${details.coldWatchPayloadKB} KB), pages=${details.historyPages}, images=${details.imageReadCount}`)
    return { metrics, details }
  } finally {
    await env.close()
  }
}

// ── Scenario 4: soak-memory ──────────────────────────────────────────────────────────────────────────────────────

async function runSoakMemory() {
  console.log(`profile-daemon: soak-memory (${SOAK_SECONDS}s)...`)
  // Pre-generate plenty of turns for rapid thread lifecycles.
  const maxCycles = Math.max(60, SOAK_SECONDS * 6)
  const turns: ReplayTurn[] = []
  for (let i = 0; i < maxCycles; i++) {
    turns.push(makeTurn([
      textBlock(`Soak cycle ${i}: inspecting module.`),
      toolCallBlock('read', { path: `src/mod${i % 12}.ts` }),
    ]))
    turns.push(makeTurn([textBlock(`Soak cycle ${i} done.\n\n${PARAGRAPH}`)]))
  }

  const env = await startEnv('soak-memory', turns)
  try {
    const worker = await env.connect('soak-worker')
    const watcher = await env.connect('soak-watcher')
    const probe = await env.connect('soak-probe')
    await watcher.peer.call('threads.watch', {})

    // Warm up one cycle so one-time caches/modules are initialized before the start snapshot.
    const warm = await worker.peer.call<ThreadInfo>('thread.start', { title: 'Soak warmup', cwd: env.projectDir })
    await worker.peer.call('thread.send', { thread: warm.id, text: 'warmup' })
    await waitDone(worker.peer, warm.id)
    await worker.peer.call('thread.archive', { thread: warm.id })

    const startSnap = await takeHeapSnapshot('soak-start')

    let cycles = 0
    let threadWatchesOpened = 0
    let fileWatchesOpened = 0
    const endAt = Date.now() + SOAK_SECONDS * 1000

    const metrics = await measurePhase('soak-memory', {
      dataDir: env.dataDir,
      traffic: env.traffic,
      probePeer: probe.peer,
      run: async () => {
        while (Date.now() < endAt && cycles < maxCycles - 2) {
          const t = await worker.peer.call<ThreadInfo>('thread.start', { title: `Soak ${cycles}`, cwd: env.projectDir })
          const tw = await watcher.peer.call<{ sub: string }>('thread.watch', { thread: t.id })
          threadWatchesOpened++
          const fw = await watcher.peer.call<{ sub: string }>('file.watch', { thread: t.id, path: `src/mod${cycles % 12}.ts` })
          fileWatchesOpened++

          await worker.peer.call('thread.send', { thread: t.id, text: `soak run ${cycles}` })
          await waitDone(worker.peer, t.id)

          await watcher.peer.call('unwatch', { sub: fw.sub })
          await watcher.peer.call('unwatch', { sub: tw.sub })
          await worker.peer.call('thread.archive', { thread: t.id })
          cycles++
        }
      },
    })

    const endSnap = await takeHeapSnapshot('soak-end')
    const heapGrowth = growth(startSnap, endSnap, 25)
    const details = {
      cycles,
      threadWatchesOpened,
      fileWatchesOpened,
      heapStartMB: startSnap.totalMB,
      heapEndMB: endSnap.totalMB,
      heapDeltaMB: round(endSnap.totalMB - startSnap.totalMB, 1),
    }
    console.log(`  soak-memory: ${cycles} cycles in ${metrics.seconds}s, heap ${startSnap.totalMB} -> ${endSnap.totalMB} MB (+${details.heapDeltaMB} MB), RSS ${metrics.rssMB.start} -> ${metrics.rssMB.end} MB`)
    return {
      metrics,
      details,
      heap: {
        start: brief(startSnap),
        end: brief(endSnap),
        growth: heapGrowth,
      },
    }
  } finally {
    await env.close()
  }
}

// ── Markdown & JSON report ───────────────────────────────────────────────────────────────────────────────────────

function gitCommit(): string {
  try { return execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim() } catch { return '?' }
}

function renderMarkdown(r: Report): string {
  const lines: string[] = [
    '# Daemon & IPC Load Profile',
    '',
    `${r.startedAt} | commit \`${r.commit}\` | Node ${r.node} | ${r.cpu} (${r.cores} cores, ${r.memoryGB} GB) | scale=${r.scale} | ${r.tokensPerSecond} tok/s | soak=${r.soakSeconds}s`,
    '',
    '## Summary',
    '',
    '| Scenario | s | CPU % (user/sys) | RSS MB (end/max) | Heap MB (end/max) | EL lag ms (p50/p95/p99/max) | GC (count / total / max ms) | Traffic (msg/s, KB/s) | Probe ping p95 ms | Probe list p95 ms | DB+WAL KB (end) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]

  for (const [name, s] of Object.entries(r.scenarios)) {
    const m = s.metrics
    lines.push(
      `| ${name} | ${m.seconds} | ${m.cpuPct.total}% (${m.cpuPct.user}/${m.cpuPct.system}) | ${m.rssMB.end} / ${m.rssMB.max} | ${m.heapMB.end} / ${m.heapMB.max} | ${m.eventLoopMs.p50} / ${m.eventLoopMs.p95} / ${m.eventLoopMs.p99} / ${m.eventLoopMs.max} | ${m.gc.count} / ${m.gc.totalMs} / ${m.gc.maxMs} | ${m.traffic.msgsPerSec} / ${m.traffic.kbPerSec} | ${m.probes.pingMs.p95} | ${m.probes.listMs.p95} | ${round(m.db.end.sqliteKB + m.db.end.walKB, 1)} |`,
    )
  }

  for (const [name, s] of Object.entries(r.scenarios)) {
    const m = s.metrics
    lines.push('', `## ${name}`, '')
    if (s.details) {
      lines.push('```json', JSON.stringify(s.details, null, 2), '```', '')
    }
    lines.push(
      `- **Memory**: RSS ${m.rssMB.start} -> ${m.rssMB.end} MB (max ${m.rssMB.max}), Heap ${m.heapMB.start} -> ${m.heapMB.end} MB (max ${m.heapMB.max}), External ${m.externalMB.start} -> ${m.externalMB.end} MB (max ${m.externalMB.max})`,
      `- **SQLite**: ${m.db.start.sqliteKB} KB (+${m.db.start.walKB} KB WAL) -> ${m.db.end.sqliteKB} KB (+${m.db.end.walKB} KB WAL)`,
      `- **Probes**: ping n=${m.probes.pingMs.count} (p50 ${m.probes.pingMs.p50} / p95 ${m.probes.pingMs.p95} / max ${m.probes.pingMs.max} ms), thread.list n=${m.probes.listMs.count} (p50 ${m.probes.listMs.p50} / p95 ${m.probes.listMs.p95} / max ${m.probes.listMs.max} ms)`,
    )
    const gcKinds = Object.entries(m.gc.byKind).map(([k, v]) => `${k}: ${v.count} (${v.totalMs} ms)`).join(', ')
    if (gcKinds) lines.push(`- **GC breakdown**: ${gcKinds}`)

    const methods = Object.entries(m.traffic.byMethod)
    if (methods.length) {
      lines.push('', '### Notification traffic (measured on client sockets)', '', '| Method | Messages | Msg/s | Total KB | KB/s |', '| --- | ---: | ---: | ---: | ---: |')
      for (const [method, t] of methods) {
        lines.push(`| \`${method}\` | ${t.messages} | ${t.msgsPerSec} | ${t.kb} | ${t.kbPerSec} |`)
      }
    }

    if (m.profile) {
      lines.push(
        '',
        `### CPU profile (\`${m.profile.file}\`)`,
        '',
        `Sampled ${m.profile.ms} ms (idle ${m.profile.idleMs} ms, program ${m.profile.programMs} ms, GC ${m.profile.gcMs} ms).`,
        '',
        '| Self ms | % | Function |',
        '| ---: | ---: | --- |',
      )
      for (const [fn, ms, pct] of m.profile.self.slice(0, 15)) lines.push(`| ${ms} | ${pct} | \`${fn}\` |`)
      lines.push('', '| Total ms | % | Function |', '| ---: | ---: | --- |')
      for (const [fn, ms, pct] of m.profile.total.slice(0, 20)) lines.push(`| ${ms} | ${pct} | \`${fn}\` |`)
    }

    if (s.heap) {
      lines.push(
        '',
        '### Heap snapshot growth (start -> end, after GC)',
        '',
        `Start: ${s.heap.start.totalMB} MB (${s.heap.start.nodes} objects) -> End: ${s.heap.end.totalMB} MB (${s.heap.end.nodes} objects).`,
        '',
        '**Top growing kinds by size:**',
        '',
        '| Kind | +count | +KB | count now |',
        '| --- | ---: | ---: | ---: |',
      )
      for (const g of s.heap.growth.bySize.slice(0, 20)) lines.push(`| \`${g.kind}\` | ${g.count} | ${g.sizeKB} | ${g.countNow} |`)
      lines.push('', '**Top growing kinds by count:**', '', '| Kind | +count | +KB | count now |', '| --- | ---: | ---: | ---: |')
      for (const g of s.heap.growth.byCount.slice(0, 20)) lines.push(`| \`${g.kind}\` | ${g.count} | ${g.sizeKB} | ${g.countNow} |`)
    }
  }

  return lines.join('\n') + '\n'
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const report: Report = {
  startedAt: new Date().toISOString(),
  commit: gitCommit(),
  node: process.version,
  cpu: cpus()[0]?.model ?? 'unknown',
  cores: cpus().length,
  memoryGB: Math.round(totalmem() / 2 ** 30),
  scale: SCALE,
  tokensPerSecond: TOKENS_PER_SECOND,
  soakSeconds: SOAK_SECONDS,
  scenarios: {},
}

const save = () => {
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(OUT, 'report.md'), renderMarkdown(report))
}

const RUNNERS: Record<ScenarioName, () => Promise<Report['scenarios'][string]>> = {
  'catalog-scale': runCatalogScale,
  'multi-stream': runMultiStream,
  'transcript-replay': runTranscriptReplay,
  'soak-memory': runSoakMemory,
}

try {
  for (const name of selected) {
    report.scenarios[name] = await RUNNERS[name]()
    save()
  }
  console.log(`\nReport written to ${join(OUT, 'report.md')} and ${join(OUT, 'report.json')}`)
} finally {
  gcObserver.disconnect()
  session.disconnect()
}
process.exit(0)
