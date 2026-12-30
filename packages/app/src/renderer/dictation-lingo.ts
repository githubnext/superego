// Fast (<1 ms), synchronous, zero-network post-processing pass for iOS Parakeet dictation transcripts.
// Extracts distinctive project/thread lingo (project name, thread title, backticked identifiers/files from recent
// messages, and open pane paths) and snaps space-split or mis-cased variants back to their exact project spelling
// while preserving surrounding punctuation and avoiding false positives on common English words.
import type { EntryRecord } from '@earendil-works/pi-durable'
import type { Pane } from '@superegotools/protocol'

export type LingoContext = {
  /** Project folder path (e.g. `thread.cwd`). */
  cwd?: string
  /** Current thread title. */
  threadTitle?: string
  /** Plain text from recent transcript messages. */
  recentMessages?: readonly string[]
  /** Paths or titles of open panes beside the thread. */
  panePaths?: readonly string[]
}

type Candidate = {
  /** Exact target spelling to snap to. */
  term: string
  /** Priority (higher wins when two terms share the same canonical key). */
  priority: number
  /** Whether a single-word match may snap casing/punctuation (not just multi-word space-split). */
  allowSingle: boolean
}

/**
 * Common English and generic programming words that should not be snapped as single-word terms on their own
 * (multi-part terms like `DictationLab`, `composer-box.tsx`, or `TestFlight` are still allowed).
 */
const COMMON_WORDS = new Set([
  'about', 'after', 'again', 'agent', 'all', 'also', 'always', 'and', 'another', 'any', 'app', 'are', 'around',
  'back', 'base', 'been', 'before', 'being', 'below', 'between', 'both', 'box', 'branch', 'build', 'bundled',
  'button', 'call', 'can', 'cancel', 'card', 'case', 'change', 'changes', 'check', 'clean', 'clear', 'click',
  'close', 'code', 'come', 'commit', 'config', 'const', 'copy', 'could', 'create', 'current', 'data', 'default',
  'delete', 'design', 'detail', 'dictation', 'diff', 'docs', 'does', 'done', 'down', 'draft', 'each', 'edit',
  'else', 'empty', 'end', 'error', 'event', 'every', 'export', 'false', 'file', 'files', 'find', 'first', 'fix',
  'flow', 'folder', 'for', 'form', 'from', 'full', 'function', 'get', 'give', 'good', 'group', 'have', 'head',
  'header', 'help', 'here', 'hide', 'high', 'hold', 'home', 'hook', 'html', 'icon', 'idle', 'image', 'import',
  'index', 'info', 'init', 'input', 'into', 'item', 'items', 'join', 'json', 'just', 'keep', 'key', 'kind',
  'know', 'label', 'last', 'layout', 'left', 'less', 'let', 'level', 'like', 'line', 'link', 'list', 'live',
  'load', 'local', 'lock', 'log', 'long', 'look', 'main', 'make', 'many', 'menu', 'merge', 'message', 'messages',
  'method', 'mode', 'model', 'more', 'most', 'move', 'much', 'must', 'name', 'need', 'never', 'new', 'next',
  'node', 'none', 'not', 'note', 'now', 'null', 'number', 'object', 'off', 'only', 'open', 'option', 'order',
  'other', 'our', 'out', 'over', 'own', 'package', 'page', 'pane', 'panes', 'part', 'pass', 'path', 'paths',
  'pick', 'plan', 'play', 'please', 'port', 'post', 'press', 'print', 'profile', 'project', 'prompt', 'props',
  'pull', 'push', 'query', 'queue', 'quick', 'read', 'readme', 'ready', 'really', 'record', 'release', 'reload',
  'remove', 'render', 'repo', 'report', 'reset', 'result', 'return', 'review', 'right', 'root', 'route', 'row',
  'rule', 'run', 'same', 'save', 'scope', 'screen', 'script', 'scroll', 'search', 'section', 'see', 'select',
  'send', 'server', 'set', 'setting', 'settings', 'share', 'sheet', 'shell', 'shift', 'short', 'should', 'show',
  'side', 'sign', 'simple', 'single', 'site', 'size', 'skip', 'slide', 'small', 'smoke', 'snap', 'some', 'sort',
  'source', 'space', 'spec', 'split', 'start', 'state', 'static', 'status', 'stay', 'step', 'still', 'stop',
  'store', 'string', 'style', 'submit', 'such', 'sure', 'switch', 'sync', 'system', 'tab', 'table', 'tabs',
  'take', 'talk', 'tap', 'target', 'task', 'tasks', 'tell', 'temp', 'term', 'terms', 'test', 'tests', 'text',
  'than', 'that', 'the', 'their', 'them', 'theme', 'then', 'there', 'these', 'they', 'thing', 'think', 'this',
  'those', 'thread', 'threads', 'through', 'time', 'timer', 'title', 'today', 'toggle', 'token', 'tool', 'tools',
  'top', 'touch', 'track', 'tree', 'true', 'try', 'turn', 'type', 'under', 'unit', 'until', 'update', 'upload',
  'use', 'used', 'user', 'users', 'using', 'value', 'values', 'variant', 'version', 'very', 'view', 'views',
  'voice', 'wait', 'want', 'watch', 'way', 'web', 'well', 'were', 'what', 'when', 'where', 'which', 'while',
  'who', 'why', 'wide', 'width', 'will', 'window', 'with', 'without', 'word', 'words', 'work', 'would', 'write',
  'your',
])

/** Lowercase alphanumeric canonical key used to match space-split / punctuation-stripped variants. */
function canonical(term: string): string {
  return term.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** True for camelCase / PascalCase / mixed-case technical terms (e.g. `DictationLab`, `iOS`, `useLocalState`). */
function isMixedCase(term: string): boolean {
  return /[a-z][A-Z]/.test(term)
}

/** True for multi-part terms joined by hyphen, underscore, or dot (e.g. `fleet-ship`, `composer-box.tsx`). */
function isDelimited(term: string): boolean {
  return /[A-Za-z0-9][-_.][A-Za-z0-9]/.test(term)
}

/** True for ALL_CAPS identifiers (at least 4 chars with underscore or >=4 uppercase letters). */
function isAllCapsIdent(term: string): boolean {
  return /^[A-Z][A-Z0-9_]{3,}$/.test(term)
}

function isDistinctive(term: string): boolean {
  return isMixedCase(term) || isDelimited(term) || isAllCapsIdent(term)
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

function addCandidate(map: Map<string, Candidate>, raw: string, priority: number, allowSingle: boolean) {
  const term = raw.trim().replace(/^['"([<{]+|['")\]>},.;:!?]+$/g, '')
  if (!term || term.length > 48 || /\s/.test(term)) return
  const key = canonical(term)
  if (!key) return
  const distinctive = isDistinctive(term)
  // Require >=4 alphanumeric chars unless it's a distinctive mixed-case term like `iOS`.
  if (key.length < 4 && !isMixedCase(term)) return
  // Skip plain common words unless the term itself is multi-part/mixed-case (e.g. `TestFlight`, `fleet-ship`).
  if (!distinctive && COMMON_WORDS.has(key)) return

  const prev = map.get(key)
  const effectiveSingle = allowSingle || distinctive
  if (!prev || priority > prev.priority || (priority === prev.priority && isDistinctive(term) && !isDistinctive(prev.term))) {
    map.set(key, { term, priority, allowSingle: effectiveSingle })
  } else if (effectiveSingle && !prev.allowSingle) {
    prev.allowSingle = true
  }
}

function addPathTerms(map: Map<string, Candidate>, path: string, priority: number) {
  const file = baseName(path)
  if (!file) return
  addCandidate(map, file, priority, true)
  const dot = file.lastIndexOf('.')
  if (dot > 0) {
    const stem = file.slice(0, dot)
    addCandidate(map, stem, priority - 1, true)
  }
}

/** Build a canonical-key → target-term lookup table from the thread & project context. */
export function buildLingoMap(context: LingoContext): Map<string, Candidate> {
  const map = new Map<string, Candidate>()

  // 1. Project folder name (lowest priority so explicit casing in title/messages wins).
  if (context.cwd) {
    const name = baseName(context.cwd)
    if (name) addCandidate(map, name, 10, true)
  }

  // 2. Thread title: distinctive terms get full snap; plain non-common words get space-split snap (and single-word
  //    snap if not a common English word, which COMMON_WORDS already filters).
  if (context.threadTitle) {
    for (const word of context.threadTitle.split(/\s+/)) {
      const cleaned = word.replace(/^['"([<{]+|['")\]>},.;:!?]+$/g, '')
      if (!cleaned) continue
      const distinctive = isDistinctive(cleaned)
      addCandidate(map, cleaned, distinctive ? 35 : 20, distinctive || !COMMON_WORDS.has(canonical(cleaned)))
    }
  }

  // 3. Open pane file names / paths.
  if (context.panePaths) {
    for (const p of context.panePaths) {
      addPathTerms(map, p, 40)
    }
  }

  // 4. Recent transcript messages: backticked code identifiers/files (highest priority) + inline distinctive identifiers.
  if (context.recentMessages) {
    const backtickRe = /`([^`\n]{2,48})`/g
    const identRe = /\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*[-_][A-Za-z0-9_-]+|[A-Za-z0-9_-]+\.(?:tsx?|jsx?|swift|css|html|json|md|rs|go|py|sh))\b/g
    for (const message of context.recentMessages) {
      for (const match of message.matchAll(backtickRe)) {
        const inner = match[1]!.trim()
        if (!inner || /\s/.test(inner)) continue
        if (inner.includes('/') || inner.includes('\\')) addPathTerms(map, inner, 50)
        else addCandidate(map, inner, 50, true)
      }
      for (const match of message.matchAll(identRe)) {
        addCandidate(map, match[0], 30, true)
      }
    }
  }

  return map
}

/**
 * Snap space-split or mis-cased variants of project/thread lingo in a dictation transcript.
 * Preserves punctuation and word boundaries; runs in O(transcript length) (<1 ms).
 */
export function snapDictationLingo(transcript: string, context: LingoContext): string {
  if (!transcript) return transcript
  const map = buildLingoMap(context)
  if (!map.size) return transcript

  // Split into alternating word tokens and non-word separators (spaces, punctuation).
  const tokens = transcript.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g)
  if (!tokens) return transcript

  const isWord = (token: string) => /^[A-Za-z0-9]+$/.test(token)
  const isJoinSep = (token: string) => /^[ -]+$/.test(token)

  // Indices of word tokens in `tokens`.
  const wordIdx: number[] = []
  for (let i = 0; i < tokens.length; i++) {
    if (isWord(tokens[i]!)) wordIdx.push(i)
  }
  if (!wordIdx.length) return transcript

  const out: string[] = []
  let cursor = 0 // next index in `tokens` to emit
  let w = 0 // current index in `wordIdx`

  while (w < wordIdx.length) {
    const startTokenIdx = wordIdx[w]!
    // Emit any leading punctuation/whitespace before this word.
    while (cursor < startTokenIdx) out.push(tokens[cursor++]!)

    let matched = false
    // Greedy longest span: try 3 words, 2 words, then 1 word.
    const maxSpan = Math.min(3, wordIdx.length - w)
    for (let span = maxSpan; span >= 1; span--) {
      const endTokenIdx = wordIdx[w + span - 1]!
      // Every separator strictly inside the span must be a plain space or hyphen (never cross punctuation).
      let clean = true
      for (let t = startTokenIdx + 1; t < endTokenIdx; t++) {
        if (!isWord(tokens[t]!) && !isJoinSep(tokens[t]!)) { clean = false; break }
      }
      if (!clean) continue

      let joined = ''
      for (let j = 0; j < span; j++) joined += tokens[wordIdx[w + j]!]!.toLowerCase()
      const hit = map.get(joined)
      if (!hit) continue
      if (span === 1 && !hit.allowSingle) continue

      out.push(hit.term)
      cursor = endTokenIdx + 1
      w += span
      matched = true
      break
    }

    if (!matched) {
      out.push(tokens[startTokenIdx]!)
      cursor = startTokenIdx + 1
      w += 1
    }
  }

  while (cursor < tokens.length) out.push(tokens[cursor++]!)
  return out.join('')
}

/** Extract plain text from the most recent conversation entries (for feeding `LingoContext.recentMessages`). */
export function extractRecentTexts(entries: readonly EntryRecord[] | undefined, limit = 20): string[] {
  if (!entries?.length) return []
  const texts: string[] = []
  for (let i = entries.length - 1; i >= 0 && texts.length < limit; i--) {
    const models = entries[i]!.model as Array<{ content?: string | Array<{ type?: string; text?: string }> }> | undefined
    if (!Array.isArray(models)) continue
    for (let m = models.length - 1; m >= 0 && texts.length < limit; m--) {
      const content = models[m]?.content
      if (!content) continue
      if (typeof content === 'string') {
        if (content.trim()) texts.push(content)
      } else if (Array.isArray(content)) {
        const parts: string[] = []
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
        }
        if (parts.length) texts.push(parts.join('\n'))
      }
    }
  }
  return texts
}

/** Extract file paths / titles from a thread's open panes (for feeding `LingoContext.panePaths`). */
export function extractPanePaths(panes: readonly Pane[] | undefined): string[] {
  if (!panes?.length) return []
  const out: string[] = []
  for (const pane of panes) {
    const params = pane.params as { path?: unknown; url?: unknown } | undefined
    if (typeof params?.path === 'string' && params.path) out.push(params.path)
    if (pane.title) out.push(pane.title)
  }
  return out
}
