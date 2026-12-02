import {useMemo} from 'react'
import {token, type ComparisonModel} from '@githubnext/projections/kit'
import {ContentView, EmptyDomain, Field, Fields, Group, Identifier, Inline, Stack, Text, ValueChange} from '@githubnext/projections/kit/react'
import type {RendererProps, ViewOptions} from '@githubnext/projections/kit/react'
import {Chip, Chips, Detail, Diffed, TextChange, emphasisOf, formatTokens, signed, useCategories, useFolds, useView, type Item} from '@tool-renderers/shared'

const ORDER = ['core', 'full', 'ego']
const KINDS: Record<string, string> = {instructions: 'Instructions', section: 'Prompt section', tool: 'Tool schema'}

type Side = 'before' | 'after'
/** Tokens by setup, then extension, on one side of the comparison. */
function totals(model: ComparisonModel, side: Side) {
  const out = new Map<string, Map<string, number>>()
  for (const row of model.entities) {
    const e = row[side] as {kind: string; data?: {setup?: string; extension?: string; tokens?: number}} | undefined
    if (!e || e.kind === 'setup' || !e.data?.setup) continue
    const bySetup = out.get(e.data.setup) ?? new Map<string, number>()
    bySetup.set(e.data.extension ?? '?', (bySetup.get(e.data.extension ?? '?') ?? 0) + (e.data.tokens ?? 0))
    out.set(e.data.setup, bySetup)
  }
  return out
}
const sum = (m: Map<string, number> | undefined) => [...(m?.values() ?? [])].reduce((a, b) => a + b, 0)
const setupKey = (id: string) => id.replace(/^setup:/, '')
const extensionOf = (e: {kind: string; data?: Record<string, unknown>}) => (e.kind === 'setup' ? undefined : (e.data?.extension as string | undefined))

export const options: ViewOptions = {
  nouns: {
    setup: {singular: 'setup', plural: 'setups'},
    tool: {singular: 'tool schema sent', plural: 'tool schemas sent'},
    section: {singular: 'prompt section sent', plural: 'prompt sections sent'},
    instructions: {singular: 'instructions sent', plural: 'instructions sent'},
  },
  facts: ({model}) => {
    const before = totals(model, 'before')
    const after = totals(model, 'after')
    const labels = new Map(model.entities.map(row => [setupKey(row.id), (row.after ?? row.before)!.label]))
    return ORDER.filter(s => after.has(s) || before.has(s)).map(s => {
      const now = sum(after.get(s)), was = sum(before.get(s)), delta = now - was
      const ids = model.entities.filter(row => (row.after ?? row.before)?.data?.setup === s).map(row => row.id).slice(0, 200)
      return {
        type: 'fact' as const, id: `tokens-${s}`, count: now,
        noun: {singular: `token · ${s}`, plural: `tokens · ${s}`},
        ...(delta > 0 ? {added: delta, tone: 'added' as const} : delta < 0 ? {removed: -delta, tone: 'removed' as const} : {}),
        ids, description: `About ${formatTokens(now)} tokens sent with every request in ${labels.get(s) ?? s}${delta ? ` (${signed(delta, formatTokens)})` : ''}.`,
      }
    })
  },
}

/** A setup's cost as one bar, its extensions in order, as wide as its share of the largest. */
function Strip({label, parts, scale, categories, order}: {label: string; parts: Map<string, number> | undefined; scale: number; categories: ReturnType<typeof useCategories>; order: string[]}) {
  const total = sum(parts)
  return (
    <Stack gap={1}>
      <Text size="xs" tone="muted">{label} ≈ {formatTokens(total)} tokens</Text>
      <div aria-hidden style={{display: 'flex', width: `${scale ? (total / scale) * 100 : 0}%`, minWidth: token.space(1), height: token.space(4), borderRadius: token.radius('sm'), overflow: 'hidden', background: token.color('bg-inset')}}>
        {order.filter(ext => (parts?.get(ext) ?? 0) > 0).map(ext => (
          <span key={ext} data-projections-category={ext} title={`${ext}: ≈ ${formatTokens(parts!.get(ext)!)}`} style={{flex: `${parts!.get(ext)} 0 0`, background: categories.color(ext)}} />
        ))}
      </div>
    </Stack>
  )
}

export function View(props: RendererProps) {
  const view = useView(props)
  const categories = useCategories(props, extensionOf, 'Extension')
  const folds = useFolds(props.scope)
  const {model, selectedId, onSelect} = props
  const before = useMemo(() => totals(model, 'before'), [model])
  const after = useMemo(() => totals(model, 'after'), [model])
  // The diff compares both revisions on one scale, in one extension order; a held pane draws its own revision alone,
  // as it would be without the comparison.
  const drawn = view.diff ? [before, after] : [view.side === 'before' ? before : after]
  const scale = Math.max(1, ...drawn.flatMap(m => [...m.values()].map(sum)))
  const order = useMemo(() => {
    const weight = new Map<string, number>()
    for (const m of drawn) for (const bySetup of m.values()) for (const [ext, n] of bySetup) weight.set(ext, Math.max(weight.get(ext) ?? 0, n))
    return [...weight].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([ext]) => ext)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [before, after, view.diff, view.side])

  const setups = view.items.filter(i => i.kind === 'setup').sort((a, b) => ORDER.indexOf(setupKey(a.id)) - ORDER.indexOf(setupKey(b.id)))
  const partsOf = (setup: string) => view.items.filter(i => i.kind !== 'setup' && i.data.setup === setup)
  const selected = selectedId ? view.item(selectedId) : undefined
  const setupsShown = folds.shown && new Set(setups.filter(s => folds.shown!.has(s.id) || partsOf(setupKey(s.id)).some(p => folds.shown!.has(p.id))).map(s => s.id))
  if (!setups.length) return <EmptyDomain>This extraction has no setups.</EmptyDomain>

  return (
    <ContentView>
      <Stack gap={4}>
        {selected && selected.kind !== 'setup' && (
          <Group title="Selected" meta={`${KINDS[selected.kind] ?? selected.kind} · ${selected.data.extension}`} padded>
            <Detail item={selected} kind={KINDS[selected.kind]}>
                <Fields>
                  <Field name="tokens">≈ <Diffed item={selected} field="tokens" format={v => formatTokens(Number(v))} /></Field>
                  {selected.data.dynamic ? <Field name="built">at run time: its cost here leaves out what's filled in then</Field> : null}
                </Fields>
                <TextChange item={selected} field="text" />
              </Detail>
          </Group>
        )}
        {folds.draw(folds.fold(setups, s => s.id, setupsShown), setup => {
          const key = setupKey(setup.id)
          const parts = partsOf(key)
          // Inside a setup the scope shows, its extensions and parts fold too; one opened from a fold is shown whole.
          const inner = setupsShown?.has(setup.id) ? folds.shown : undefined
          const was = sum(before.get(key)), now = sum(after.get(key))
          const both = view.diff && was !== now
          const shown = view.diff ? after : view.side === 'before' ? before : after
          const byExtension = order.map(ext => [ext, parts.filter(p => p.data.extension === ext).sort((a, b) => Number(b.data.tokens) - Number(a.data.tokens) || (a.label < b.label ? -1 : 1))] as const).filter(([, list]) => list.length)
          return (
            <Group
              key={setup.id}
              id={setup.id}
              title={setup.label}
              selected={selectedId === setup.id}
              onSelect={onSelect}
              meta={both ? <ValueChange layout="inline" before={`≈ ${formatTokens(was)}`} after={`≈ ${formatTokens(now)} per turn (${signed(now - was, formatTokens)})`} /> : `≈ ${formatTokens(sum(shown.get(key)))} tokens per turn`}
              {...(view.marked ? {change: setup.row, emphasis: emphasisOf(props, setup), mark: setup.change} : {})}
              holdsChanges={parts.some(p => p.change !== 'unchanged')}
              padded
            >
                <Stack gap={4}>
                  <Text size="sm" tone="muted">{String(setup.data.about ?? '')}</Text>
                  {both ? (
                    <Stack gap={2}>
                      <Strip label="Before" parts={before.get(key)} scale={scale} categories={categories} order={order} />
                      <Strip label="After" parts={after.get(key)} scale={scale} categories={categories} order={order} />
                    </Stack>
                  ) : (
                    <Strip label="Each request" parts={shown.get(key)} scale={scale} categories={categories} order={order} />
                  )}
                  <Stack gap={3}>
                    {folds.draw(folds.fold(byExtension, ([ext]) => `ext:${key}/${ext}`, inner && new Set(byExtension.filter(([, list]) => list.some(p => inner.has(p.id))).map(([ext]) => `ext:${key}/${ext}`))), ([ext, list]) => {
                      const extWas = before.get(key)?.get(ext) ?? 0, extNow = after.get(key)?.get(ext) ?? 0
                      return (
                        <Stack key={ext} gap={2}>
                          <Inline gap={2} align="center">
                            {categories.swatch(ext)}
                            <Text weight="semibold"><Identifier>{ext}</Identifier></Text>
                            <Text size="sm" tone="muted">
                              {view.diff && extWas !== extNow
                                ? <ValueChange layout="inline" before={`≈ ${formatTokens(extWas)}`} after={`≈ ${formatTokens(extNow)}`} />
                                : `≈ ${formatTokens((shown.get(key)?.get(ext)) ?? 0)}`}
                            </Text>
                          </Inline>
                          <Chips label={`${ext} in ${setup.label}`}>
                            {folds.draw(folds.fold(list, p => p.id, inner), (part: Item) => (
                              <Chip
                                key={part.id}
                                item={part}
                                selected={selectedId === part.id}
                                onSelect={onSelect}
                                emphasis={emphasisOf(props, part)}
                                marked={view.marked}
                                quiet={Boolean(part.data.dynamic)}
                                description={`${KINDS[part.kind] ?? part.kind}, about ${part.data.tokens} tokens`}
                              >
                                <Text size="xs" tone="muted">{part.data.dynamic ? '≥' : ''}{formatTokens(Number(part.data.tokens))}</Text>
                              </Chip>
                            ), 'parts', 'li')}
                          </Chips>
                        </Stack>
                      )
                    }, 'extensions')}
                  </Stack>
                </Stack>
            </Group>
          )
        }, 'setups')}
      </Stack>
    </ContentView>
  )
}
