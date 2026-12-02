import type {ReactNode} from 'react'
import {token} from '@githubnext/projections/kit'
import {ContentView, EmptyDomain, Field, Fields, Group, Inline, Stack, Text, ValueChange} from '@githubnext/projections/kit/react'
import type {RendererProps, ViewOptions} from '@githubnext/projections/kit/react'
import {
  Chip, Chips, Detail, Diffed, EFFECT_LABEL, GATES, GATE_LABEL, REACH, REACH_LABEL, countFact, emphasisOf, exposed, useCategories, useFolds, useView, type Folds, type Item,
} from '@tool-renderers/shared'

export const options: ViewOptions = {
  nouns: {tool: {singular: 'tool', plural: 'tools'}},
  facts: ({model}) => [
    countFact(model, 'exposed', e => exposed(e.data ?? {}), {singular: 'acts beyond this machine unasked', plural: 'act beyond this machine unasked'},
      'Tools that change something on other machines or in the outside world with nothing between the agent and the effect.', 'modified'),
    countFact(model, 'unreviewed', e => e.data?.reach === 'unreviewed', {singular: 'unreviewed', plural: 'unreviewed'},
      'Tools the review (tool-surface/review.json) doesn\'t place yet.', 'modified'),
    countFact(model, 'conflicts', e => (e.data?.conflicts ?? []).length > 0, {singular: 'review the code contradicts', plural: 'reviews the code contradicts'},
      'Tools whose code says they reach further than their review does.', 'removed'),
  ],
}

const placeOf = (item: Item) => `${REACH_LABEL[String(item.data.reach)] ?? item.data.reach} · ${GATE_LABEL[String(item.data.gate)] ?? item.data.gate}`

function ToolChip({item, props, categories, marked}: {item: Item; props: RendererProps; categories: ReturnType<typeof useCategories>; marked: boolean}) {
  const reach = item.was('reach'), gate = item.was('gate')
  const moved = reach || gate
  const conflicted = ((item.data.conflicts as string[] | undefined) ?? []).length > 0
  return (
    <Chip
      item={item}
      selected={props.selectedId === item.id}
      onSelect={props.onSelect}
      emphasis={emphasisOf(props, item)}
      marked={marked}
      categories={categories}
      category={String(item.data.extension)}
      quiet={item.data.effect === 'read'}
      flag={conflicted}
      description={`${item.data.extension}, ${EFFECT_LABEL[String(item.data.effect)] ?? ''}, ${placeOf(item)}${conflicted ? ', its code contradicts its review' : ''}`}
    >
      {item.data.effect === 'read' && <Text size="xs" tone="muted">reads</Text>}
      {conflicted && <Text size="xs" tone="flag">code says more</Text>}
      {moved && (
        <Text size="xs" tone="muted">
          from {REACH_LABEL[String((reach ?? {before: item.data.reach}).before)] ?? '?'} · {GATE_LABEL[String((gate ?? {before: item.data.gate}).before)] ?? '?'}
        </Text>
      )}
    </Chip>
  )
}

const extensionOf = (e: {data?: Record<string, unknown>}) => e.data?.extension as string | undefined
const byName = (a: Item, b: Item) => String(a.data.extension).localeCompare(String(b.data.extension)) || a.label.localeCompare(b.label)

export function View(props: RendererProps) {
  const view = useView(props)
  const categories = useCategories(props, extensionOf, 'Extension')
  const folds: Folds = useFolds(props.scope)
  const tools = view.items.filter(i => i.kind === 'tool').sort(byName)
  if (!tools.length) return <EmptyDomain>This extraction has no tools.</EmptyDomain>
  const wide = (props.viewport?.width ?? 1200) >= 760
  const at = (reach: string, gate: string) => tools.filter(t => t.data.reach === reach && t.data.gate === gate)
  const unreviewed = tools.filter(t => t.data.reach === 'unreviewed' || t.data.gate === 'unreviewed')
  const selected = props.selectedId ? view.item(props.selectedId) : undefined
  // Under the Changes scope each list keeps the tools it shows and folds the rest ("12 unchanged tools").
  const chips = (list: Item[], label: string): ReactNode =>
    list.length ? (
      <Chips label={label}>
        {folds.draw(folds.fold(list, t => t.id), t => <ToolChip key={t.id} item={t} props={props} categories={categories} marked={view.marked} />, 'tools', 'li')}
      </Chips>
    ) : null

  const cell = {padding: token.space(2), borderTop: `${token.var('border-width')} solid ${token.color('border-muted')}`, minWidth: 0}
  return (
    <ContentView>
      <Stack gap={4}>
        {selected && (
          <Group title="Selected" meta={String(selected.data.extension)} padded>
              <Detail item={selected} kind="tool">
                <Fields>
                  <Field name="reaches"><Diffed item={selected} field="reach" format={v => REACH_LABEL[String(v)] ?? String(v)} /></Field>
                  <Field name="between"><Diffed item={selected} field="gate" format={v => GATE_LABEL[String(v)] ?? String(v)} /></Field>
                  <Field name="effect"><Diffed item={selected} field="effect" format={v => EFFECT_LABEL[String(v)] ?? String(v)} /></Field>
                  <Field name="why"><Diffed item={selected} field="why" format={v => (v == null ? 'Not reviewed yet' : String(v))} /></Field>
                  {((selected.data.signals as string[]) ?? []).length > 0 && <Field name="code">{(selected.data.signals as string[]).join('; ')}</Field>}
                  {((selected.data.conflicts as string[]) ?? []).map(c => <Field key={c} name="conflict">{c}</Field>)}
                </Fields>
              </Detail>
          </Group>
        )}
        {unreviewed.length > 0 && (
          <Group title="Unreviewed" meta="Not in tool-surface/review.json yet" padded>
            {chips(unreviewed, 'Unreviewed tools')}
          </Group>
        )}
        {wide ? (
          <Group title="Reach and what stands between" meta="Muted: only reads">
            <div role="table" aria-label="Tools by reach and gate" style={{display: 'grid', gridTemplateColumns: `minmax(7rem, 0.8fr) repeat(${REACH.length}, minmax(0, 1fr))`}}>
              <div role="row" style={{display: 'contents'}}>
                <div role="columnheader" style={{padding: token.space(2)}} />
                {REACH.map(r => (
                  <div key={r} role="columnheader" style={{padding: token.space(2)}}><Text size="sm" weight="semibold">{REACH_LABEL[r]}</Text></div>
                ))}
              </div>
              {GATES.map(g => (
                <div key={g} role="row" style={{display: 'contents'}}>
                  <div role="rowheader" style={cell}><Text size="sm" weight="semibold">{GATE_LABEL[g]}</Text></div>
                  {REACH.map(r => (
                    <div key={r} role="cell" style={cell}>{chips(at(r, g), `${REACH_LABEL[r]}, ${GATE_LABEL[g]}`)}</div>
                  ))}
                </div>
              ))}
            </div>
          </Group>
        ) : (
          [...REACH].reverse().map(r => {
            const here = tools.filter(t => t.data.reach === r)
            if (!here.length) return null
            return (
              <Group key={r} title={REACH_LABEL[r]!} padded>
                  <Stack gap={2}>
                    {GATES.map(g => {
                      const list = at(r, g)
                      return list.length ? (
                        <Stack key={g} gap={1}>
                          <Text size="sm" weight="semibold">{GATE_LABEL[g]}</Text>
                          {chips(list, `${REACH_LABEL[r]}, ${GATE_LABEL[g]}`)}
                        </Stack>
                      ) : null
                    })}
                  </Stack>
              </Group>
            )
          })
        )}
      </Stack>
    </ContentView>
  )
}
