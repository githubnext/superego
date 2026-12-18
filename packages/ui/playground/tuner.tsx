// The token tuner (`pnpm ui:playground`, then /tuner.html): every token styles.css declares, and the values styles.css
// and app.css hard-code that no token names yet, to dial in by eye on the real components, light and dark side by side.
// Pointing at a token lights what it reaches; ↺ puts a value back, Reset all every one; holding Compare (or \) shows
// the original. Export writes the changes as a patch for styles.css, app.css, superego.ts and derive.ts (the generator's
// inputs, for the colours it makes), or as CSS variables. What's changed is kept in localStorage. A dev page: nothing of
// it reaches the app's bundle.
import { StrictMode, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import tunerCss from './tuner.css?raw'
import { ArrowCounterClockwiseIcon, Button, ConfirmDialog, Dialog, MagnifyingGlassIcon, PortalAttributesContext, SegmentedControl, Slider, SparkleIcon, Switch, TooltipProvider } from '../src/index.ts'
import {
  GROUP_ORDER, LITERALS, LITERAL_KINDS, SIDES, TOKENS, WHOLE, dependents, exportChanges, hexOf, isChanged, literalNumber, literalText, loosen, px, rewritten, rulesOf,
  seconds, sidesCss, typePx, typeValue, valueOf, withAlpha, type Literal, type LiteralValues, type Rule, type Side, type Token, type TokenValues,
} from './tuner-model.ts'
import { SECTIONS } from './tuner-specimens.tsx'

// ── State, kept across reloads ──────────────────────────────────────────────────────────────────────────────────────

type Saved = { tokens: TokenValues; literals: LiteralValues; query: string; changedOnly: boolean; closed: string[] }
const KEY = 'superego-tuner'
const EMPTY: Saved = { tokens: {}, literals: {}, query: '', changedOnly: false, closed: [] }

function load(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Saved> | null
    // What's changed and which groups are folded are kept; a filter isn't, so a reload shows every token again.
    return { ...EMPTY, ...saved, query: '', changedOnly: false }
  } catch (error) {
    console.error('The tuner\'s saved values couldn\'t be read; starting from the originals', error)
    return EMPTY
  }
}

/** A <style> in the head, kept to `text`, in the order first drawn. */
function useStyle(id: string, text: string) {
  useEffect(() => {
    let style = document.getElementById(id) as HTMLStyleElement | null
    if (!style) { style = document.createElement('style'); style.id = id; document.head.append(style) }
    if (style.textContent !== text) style.textContent = text
  }, [id, text])
}

// ── What a token reaches ────────────────────────────────────────────────────────────────────────────────────────────

const cells = () => [...document.querySelectorAll<HTMLElement>('[data-tuner-cell]')]

/** How an element takes a value: as it's drawn, or only in a state (hovered, focused, open, pressed). */
type Hit = 'drawn' | 'state'
type Found = { elements: Map<Element, Hit>; whole: boolean }

/** The elements the rules' selectors find in the sides, those drawn in one of `tokens` inline, and whether a rule styles the whole page. */
function reach(rules: Rule[], tokens: string[], roots = cells()): Found {
  const elements = new Map<Element, Hit>()
  const add = (el: Element, hit: Hit) => { if (elements.get(el) !== 'drawn') elements.set(el, hit) }
  let whole = false
  for (const rule of rules) {
    for (const { selector, state } of loosen(rule.selector)) {
      if (WHOLE.has(selector)) { whole = true; continue }
      for (const root of roots) {
        try { for (const el of root.querySelectorAll(selector)) add(el, state ? 'state' : 'drawn') } catch { /* a selector loosened past what's valid: skipped */ }
      }
    }
  }
  for (const token of tokens) for (const root of roots) for (const el of root.querySelectorAll(`[style*="${token})"], [style*="${token},"]`)) add(el, 'drawn')
  return { elements, whole }
}

const tokenReach = (name: string, roots?: HTMLElement[]) => reach(rulesOf(name), dependents(name), roots)
const literalReach = (literal: Literal, roots?: HTMLElement[]) => reach([...new Set(literal.occurrences.map((o) => o.rule))], [], roots)

/** The specimens' names `found` lights. */
function specimens({ elements, whole }: Found): string[] {
  if (whole) return ['everything']
  return [...new Set([...elements.keys()].map((el) => el.closest('[data-specimen]')?.getAttribute('data-specimen')).filter((n): n is string => !!n))]
}

/** Lights what `found` reaches, and steps the rest back; nothing for none. */
function light(found: Found | null) {
  for (const el of document.querySelectorAll('[data-tuner-hit], [data-tuner-lit]')) { el.removeAttribute('data-tuner-hit'); el.removeAttribute('data-tuner-lit') }
  const sides = document.querySelector('.tn-sides')
  if (!found) return sides?.removeAttribute('data-highlighting')
  sides?.setAttribute('data-highlighting', '')
  if (found.whole) for (const el of document.querySelectorAll('[data-tuner-cell] [data-specimen]')) el.setAttribute('data-tuner-lit', '')
  for (const [el, hit] of found.elements) {
    el.setAttribute('data-tuner-hit', hit)
    el.closest('[data-specimen]')?.setAttribute('data-tuner-lit', '')
  }
}

// ── The page ────────────────────────────────────────────────────────────────────────────────────────────────────────

function Tuner() {
  const [saved, setSaved] = useState(load)
  const [comparing, setComparing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [uses, setUses] = useState<Map<string, string[]>>(new Map())
  const save = (patch: Partial<Saved> | ((was: Saved) => Partial<Saved>)) => setSaved((was) => ({ ...was, ...(typeof patch === 'function' ? patch(was) : patch) }))
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(saved)) }, [saved])

  const shownTokens = comparing ? {} : saved.tokens
  const shownLiterals = comparing ? {} : saved.literals
  const sheets = useMemo(() => rewritten(shownLiterals), [JSON.stringify(shownLiterals)])
  useStyle('tn-styles', sheets['packages/ui/src/styles.css'])
  useStyle('tn-app', sheets['packages/app/src/renderer/app.css'])
  useStyle('tn-sides', useMemo(() => sidesCss(shownTokens), [JSON.stringify(shownTokens)]))
  useStyle('tn-tuner', tunerCss)

  // Holding \ compares too, where no field has the keyboard.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && e.target.matches('input, textarea, select, [contenteditable]')
    const down = (e: KeyboardEvent) => { if (e.key === '\\' && !typing(e)) { e.preventDefault(); setComparing(true) } }
    const up = (e: KeyboardEvent) => { if (e.key === '\\') setComparing(false) }
    addEventListener('keydown', down)
    addEventListener('keyup', up)
    addEventListener('blur', () => setComparing(false))
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up) }
  }, [])

  // Which specimens each token and literal reaches, once they're drawn: the light side's, as the dark's are the same.
  useEffect(() => {
    const id = requestIdleCallback(() => {
      const roots = cells().filter((c) => c.dataset.tunerSide === 'light')
      const found = new Map<string, string[]>()
      for (const token of TOKENS) found.set(token.name, specimens(tokenReach(token.name, roots)))
      for (const literal of LITERALS) found.set(literal.key, specimens(literalReach(literal, roots)))
      setUses(found)
    })
    return () => cancelIdleCallback(id)
  }, [])

  const setToken = (token: Token, side: Side | 'both', value: string) => save((was) => {
    const current = { ...was.tokens[token.name] }
    for (const s of side === 'both' ? SIDES : [side]) {
      if (value === token.original[s]) delete current[s]
      else current[s] = value
    }
    const tokens = { ...was.tokens }
    if (Object.keys(current).length) tokens[token.name] = current
    else delete tokens[token.name]
    return { tokens }
  })
  const resetToken = (token: Token) => save((was) => { const tokens = { ...was.tokens }; delete tokens[token.name]; return { tokens } })
  const setLiteral = (literal: Literal, value: string | undefined) => save((was) => {
    const literals = { ...was.literals }
    if (value === undefined || value === literal.literal) delete literals[literal.key]
    else literals[literal.key] = value
    return { literals }
  })

  const changed = TOKENS.filter((t) => isChanged(t, saved.tokens)).length + Object.keys(saved.literals).length
  return (
    <TooltipProvider>
      <div className={`tn ${comparing ? 'is-comparing' : ''}`}>
        <header className="tn-bar">
          <a className="tn-brand" href="./"><SparkleIcon size={16} weight="fill" aria-hidden /> Superego UI</a>
          <span className="tn-bar__title">Token tuner</span>
          <span className="tn-bar__count">{changed ? `${changed} changed` : 'No changes'}</span>
          <span className="tn-bar__fill" />
          <Button className={`tn-compare ${comparing ? 'is-on' : ''}`} disabled={!changed}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setComparing(true) }}
            onPointerUp={() => setComparing(false)} onPointerCancel={() => setComparing(false)}
            onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') setComparing(true) }} onKeyUp={() => setComparing(false)}>
            {comparing ? 'Showing the original' : 'Hold to compare'} <kbd>\</kbd>
          </Button>
          <Button disabled={!changed} onClick={() => setResetting(true)}>Reset all</Button>
          <Button variant="primary" disabled={!changed} onClick={() => setExporting(true)}>Export…</Button>
        </header>
        <aside className="tn-panel-side">
          <TokenPanel saved={saved} save={save} uses={uses} setToken={setToken} resetToken={resetToken} setLiteral={setLiteral} />
        </aside>
        <main className="tn-sides">
          <div className="tn-sides__heads"><span>Light</span><span>Dark</span></div>
          {SECTIONS.map((section) => (
            <section key={section.id} className="tn-section" id={section.id}>
              <h2 className="tn-section__title">{section.title}</h2>
              <div className="tn-pair">
                {SIDES.map((side) => (
                  <PortalAttributesContext.Provider key={side} value={{ 'data-tuner-side': side }}>
                    <div className="tn-cell" data-tuner-side={side} data-tuner-cell="">{section.draw()}</div>
                  </PortalAttributesContext.Provider>
                ))}
              </div>
            </section>
          ))}
        </main>
      </div>
      {exporting && <ExportDialog saved={saved} onClose={() => setExporting(false)} />}
      {resetting && <ConfirmDialog title="Reset every value?" description={`The ${changed} changes go back to what the files say.`} confirmLabel="Reset all" tone="danger"
        onConfirm={() => save({ tokens: {}, literals: {} })} onClose={() => setResetting(false)} />}
    </TooltipProvider>
  )
}

// ── The panel ───────────────────────────────────────────────────────────────────────────────────────────────────────

type PanelProps = {
  saved: Saved; save(patch: Partial<Saved>): void; uses: Map<string, string[]>
  setToken(token: Token, side: Side | 'both', value: string): void; resetToken(token: Token): void; setLiteral(literal: Literal, value: string | undefined): void
}

function TokenPanel({ saved, save, uses, setToken, resetToken, setLiteral }: PanelProps) {
  const query = saved.query.trim().toLowerCase()
  const matches = (text: string) => !query || text.toLowerCase().includes(query)
  const tokens = TOKENS.filter((t) => matches(`${t.name} ${t.role ?? ''} ${t.group}`) && (!saved.changedOnly || isChanged(t, saved.tokens)))
  const literals = LITERALS.filter((l) => matches(`${l.kind.title} ${l.literal}`) && (!saved.changedOnly || l.key in saved.literals))
  const toggle = (group: string) => save({ closed: saved.closed.includes(group) ? saved.closed.filter((g) => g !== group) : [...saved.closed, group] })
  const group = (title: string, count: number, changed: number, rows: ReactNode) => !count ? null : (
    <details key={title} className="tn-group" open={!saved.closed.includes(title)} onToggle={(e) => { if (e.currentTarget.open === saved.closed.includes(title)) toggle(title) }}>
      <summary className="tn-group__title">{title}<span className="tn-group__count">{changed ? <b>{changed} changed</b> : count}</span></summary>
      {rows}
    </details>
  )
  return (
    <div className="tn-panel" onMouseLeave={() => light(null)}>
      <div className="tn-panel__search">
        <MagnifyingGlassIcon aria-hidden />
        <input className="superego-field" placeholder="Filter tokens" value={saved.query} onChange={(e) => save({ query: e.target.value })} aria-label="Filter tokens" />
        <label className="tn-panel__changed"><Switch label="Changed only" checked={saved.changedOnly} onChange={(changedOnly) => save({ changedOnly })} /> Changed</label>
      </div>
      {GROUP_ORDER.map((title) => {
        const inGroup = tokens.filter((t) => t.group === title)
        return group(title, inGroup.length, inGroup.filter((t) => isChanged(t, saved.tokens)).length,
          inGroup.map((token) => <TokenRow key={token.name} token={token} values={saved.tokens} uses={uses.get(token.name)} set={setToken} reset={resetToken} />))
      })}
      <h3 className="tn-panel__part">Hard-coded: no token yet</h3>
      {LITERAL_KINDS.map((kind) => {
        const inKind = literals.filter((l) => l.kind === kind)
        return group(kind.title, inKind.length, inKind.filter((l) => l.key in saved.literals).length,
          inKind.map((literal) => <LiteralRow key={literal.key} literal={literal} value={saved.literals[literal.key]} uses={uses.get(literal.key)} set={setLiteral} />))
      })}
    </div>
  )
}

function Uses({ names }: { names: string[] | undefined }) {
  if (!names) return null
  if (!names.length) return <span className="tn-row__uses is-none" title="No specimen here draws with it">no specimen</span>
  return <span className="tn-row__uses" title={names.join(', ')}>{names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ')}</span>
}

function TokenRow({ token, values, uses, set, reset }: { token: Token; values: TokenValues; uses: string[] | undefined; set: PanelProps['setToken']; reset(token: Token): void }) {
  const changed = isChanged(token, values)
  const sides: (Side | 'both')[] = token.paired ? ['light', 'dark'] : ['both']
  const value = (side: Side | 'both') => valueOf(token, side === 'both' ? 'light' : side, values)
  const original = (side: Side | 'both') => token.original[side === 'both' ? 'light' : side]
  return (
    <div className={`tn-row tn-row--${token.kind} ${changed ? 'is-changed' : ''}`} onMouseEnter={() => light(tokenReach(token.name))}>
      <div className="tn-row__head">
        <code className="tn-row__name" title={token.role ?? token.declared}>{token.name.replace('--superego-', '')}</code>
        {token.generated && <span className="tn-row__tag" title="Generated by derive.ts: exported as the generator's input">gen</span>}
        <Uses names={uses} />
        <button type="button" className="tn-reset" aria-label={`Reset ${token.name}`} title="Reset" disabled={!changed} onClick={() => reset(token)}><ArrowCounterClockwiseIcon aria-hidden /></button>
      </div>
      <div className={`tn-row__sides ${sides.length > 1 ? 'is-paired' : ''}`}>
        {sides.map((side) => (
          <ValueField key={side} token={token} side={side} value={value(side)} original={original(side)} onChange={(v) => set(token, side, v)} />
        ))}
      </div>
    </div>
  )
}

/** One side's value of a token, as its kind is best set: a picker and a field, a slider and a field, or a field. */
function ValueField({ token, side, value, original, onChange }: { token: Token; side: Side | 'both'; value: string; original: string; onChange(value: string): void }) {
  const label = side === 'both' ? undefined : side === 'light' ? 'L' : 'D'
  const changed = value !== original
  const tag = label && <span className="tn-field__side" title={side}>{label}</span>
  if (token.kind === 'colour') return <ColourField token={token} side={side === 'both' ? 'light' : side} value={value} changed={changed} tag={tag} onChange={onChange} />
  const read = (v: string) => token.kind === 'type' ? typePx(v) : token.kind === 'length' ? px(v) : token.kind === 'duration' ? seconds(v) : token.kind === 'number' ? Number(v) : undefined
  const number = read(value)
  if (number !== undefined && !Number.isNaN(number)) {
    const base = read(original)
    const [min, max, step] = token.kind === 'type' ? [8, 36, 0.5] : token.kind === 'duration' ? [0, 1, 0.01] : token.kind === 'number' ? [Math.min(0.8, base ?? 1), Math.max(2, (base ?? 1) * 1.6), 0.01] : [0, Math.max(32, Math.ceil((base ?? 8) * 2)), 1]
    const write = (n: number) => onChange(token.kind === 'type' ? typeValue(n) : token.kind === 'length' ? `${n}px` : token.kind === 'duration' ? literalText(n, original, 's') : String(n))
    return (
      <div className={`tn-field tn-field--number ${changed ? 'is-changed' : ''}`}>
        {tag}
        <Slider label={token.name} min={min} max={max} step={step} value={Math.min(max, Math.max(min, number))} onChange={(n) => write(Number((Math.round(n / step) * step).toFixed(3)))} />
        <NumberInput value={number} onCommit={write} label={`${token.name} ${side}`} />
        <span className="tn-field__unit">{token.kind === 'number' ? '' : token.kind === 'duration' ? 's' : 'px'}</span>
      </div>
    )
  }
  const long = token.kind === 'shadow' || value.length > 36
  return (
    <div className={`tn-field ${changed ? 'is-changed' : ''}`}>
      {tag}
      {token.kind === 'shadow' && <span className="tn-field__shadow" data-tuner-side={side === 'both' ? 'light' : side}><span style={{ boxShadow: `var(${token.name})` }} /></span>}
      {long
        ? <textarea className="superego-field tn-field__text" rows={2} value={value} spellCheck={false} onChange={(e) => onChange(e.target.value)} aria-label={`${token.name} ${side}`} />
        : <input className="superego-field tn-field__text" value={value} spellCheck={false} list={token.kind === 'font' ? 'tn-fonts' : undefined} onChange={(e) => onChange(e.target.value)} aria-label={`${token.name} ${side}`} />}
    </div>
  )
}

/** A number typed in: taken on Enter or as the field's left, with a point or a comma. */
function NumberInput({ value, onCommit, label }: { value: number; onCommit(value: number): void; label: string }) {
  const commit = (text: string) => { const n = Number(text.trim().replace(',', '.')); if (text.trim() && !Number.isNaN(n) && n !== value) onCommit(n) }
  return (
    <input key={value} className="superego-field tn-field__number" inputMode="decimal" defaultValue={String(value)} aria-label={label}
      onBlur={(e) => commit(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget.value) }} />
  )
}

/** A colour: its swatch as the side draws it (a picker under it), and its CSS. Picked, it keeps the alpha it had. */
function ColourField({ token, side, value, changed, tag, onChange }: { token: Token; side: Side; value: string; changed: boolean; tag: ReactNode; onChange(value: string): void }) {
  const swatch = useRef<HTMLSpanElement>(null)
  const [drawn, setDrawn] = useState<{ hex: string; alpha: number }>()
  // What the picker starts from: the value, or where it isn't a plain colour (a var(), a color-mix()), as it's drawn.
  useEffect(() => {
    const parsed = hexOf(value)
    if (parsed) return setDrawn(parsed)
    const frame = requestAnimationFrame(() => { if (swatch.current) setDrawn(hexOf(getComputedStyle(swatch.current).backgroundColor)) })
    return () => cancelAnimationFrame(frame)
  }, [value])
  return (
    <div className={`tn-field tn-field--colour ${changed ? 'is-changed' : ''}`}>
      {tag}
      <span className="tn-swatch" data-tuner-side={side}>
        <span ref={swatch} style={{ background: `var(${token.name})` }} />
        <input type="color" value={drawn?.hex ?? '#000000'} onChange={(e) => onChange(withAlpha(e.target.value, drawn?.alpha ?? 1))} aria-label={`Pick ${token.name} ${side}`} />
      </span>
      <input className="superego-field tn-field__text" value={value} spellCheck={false} onChange={(e) => onChange(e.target.value)} aria-label={`${token.name} ${side}`} />
    </div>
  )
}

function LiteralRow({ literal, value, uses, set }: { literal: Literal; value: string | undefined; uses: string[] | undefined; set(literal: Literal, value: string | undefined): void }) {
  const { kind } = literal
  const shown = value ?? literal.literal
  const n = literalNumber(shown)
  const files = [...new Set(literal.occurrences.map((o) => o.file.split('/').at(-1)))].join(', ')
  return (
    <div className={`tn-row ${value !== undefined ? 'is-changed' : ''}`} onMouseEnter={() => light(literalReach(literal))}>
      <div className="tn-row__head">
        <code className="tn-row__name">{literal.literal}{literal.scaled ? ' × scale' : ''}</code>
        <span className="tn-row__tag" title={literal.occurrences.map((o) => o.rule.selector).join('\n')}>{literal.occurrences.length}× {files}</span>
        <Uses names={uses} />
        <button type="button" className="tn-reset" aria-label={`Reset ${literal.literal}`} title="Reset" disabled={value === undefined} onClick={() => set(literal, undefined)}><ArrowCounterClockwiseIcon aria-hidden /></button>
      </div>
      <div className="tn-field tn-field--number">
        <Slider label={`${kind.title} ${literal.literal}`} min={kind.min} max={kind.max} step={kind.step} value={Math.min(kind.max, Math.max(kind.min, n))}
          onChange={(next) => set(literal, literalText(Math.round(next / kind.step) * kind.step, literal.literal, kind.unit))} />
        <input className="superego-field tn-field__number" value={shown} spellCheck={false} onChange={(e) => set(literal, e.target.value)} aria-label={`${kind.title} ${literal.literal}`} />
      </div>
    </div>
  )
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function ExportDialog({ saved, onClose }: { saved: Saved; onClose(): void }) {
  const [tab, setTab] = useState<'patch' | 'css'>('patch')
  const [copied, setCopied] = useState(false)
  const result = useMemo(() => exportChanges(saved.tokens, saved.literals), [saved])
  const text = tab === 'patch' ? result.patch : result.css
  const copy = () => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, (error: Error) => {
    console.error('Copying the export failed', error)
    alert(`Copying failed: ${error.message}`)
  })
  return (
    <Dialog title={`Export ${result.count} changes`} size="large" onClose={onClose}
      footer={<><span className="tn-export__hint">{tab === 'patch' ? 'pbpaste | git apply' : 'Paste into any stylesheet after styles.css'}</span><Button onClick={onClose}>Close</Button><Button variant="primary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</Button></>}>
      <div className="tn-export">
        <SegmentedControl<'patch' | 'css'> label="Format" value={tab} onChange={setTab} options={[{ value: 'patch', label: 'Patch for the files' }, { value: 'css', label: 'CSS variables' }]} />
        {tab === 'patch' && result.notes.length > 0 && <ul className="tn-export__notes">{result.notes.map((note) => <li key={note}>{note}</li>)}</ul>}
        <pre className="tn-export__text superego-selectable">{text || 'Nothing to write.'}</pre>
      </div>
    </Dialog>
  )
}

const FONTS = ['ui-sans-serif', '-apple-system', 'BlinkMacSystemFont', '"Inter"', '"Helvetica Neue"', '"SF Pro Text"', 'Georgia', 'ui-monospace', '"SF Mono"', '"JetBrains Mono"', 'Menlo', 'monospace', 'sans-serif', 'serif']

// Kept on its element, so a module reloaded by Vite draws into the same root.
const container = document.getElementById('root') as HTMLElement & { tuner?: Root }
container.tuner ??= createRoot(container)
container.tuner.render(
  <StrictMode>
    <Tuner />
    <datalist id="tn-fonts">{FONTS.map((f) => <option key={f} value={f} />)}</datalist>
  </StrictMode>,
)
