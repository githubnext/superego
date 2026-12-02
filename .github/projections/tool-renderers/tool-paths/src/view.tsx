import {changeMark, token} from '@githubnext/projections/kit'
import {ChangePills, ChangeStatus, ContentView, EmptyDomain, Group, Identifier, Inline, Stack, Text, ValueChange} from '@githubnext/projections/kit/react'
import type {PillItem, RendererProps, ViewOptions} from '@githubnext/projections/kit/react'
import {Chip, Chips, GATE_LABEL, Lane, REACH_LABEL, countFact, emphasisOf, exposed, useCategories, useFolds, useView, type Item, type Link, type View as ToolView} from '@tool-renderers/shared'

const TEACHERS: Record<string, string> = {section: 'Prompt section', instructions: 'Instructions', tool: 'Tool description'}

export const options: ViewOptions = {
  nouns: {
    tool: {singular: 'tool', plural: 'tools'},
    section: {singular: 'teaching section', plural: 'teaching sections'},
    instructions: {singular: 'instructions', plural: 'instructions'},
    teaches: {singular: 'mention', plural: 'mentions'},
  },
  facts: ({model}) => {
    const taught = new Set<string>()
    for (const row of model.relationships) if (row.after) taught.add(row.after.to)
    return [
      countFact(model, 'untaught', e => e.kind === 'tool' && !taught.has(e.id), {singular: 'taught only by itself', plural: 'taught only by themselves'},
        'Tools no prompt section, instructions or other tool names: the agent learns of them from their own description alone.'),
      countFact(model, 'plain-row', e => e.kind === 'tool' && !e.data?.row, {singular: 'drawn as a plain row', plural: 'drawn as plain rows'},
        'Tools no extension draws a row for: the transcript shows their raw call and result.'),
      countFact(model, 'exposed', e => e.kind === 'tool' && exposed({...e.data, effect: 'act'}), {singular: 'reaches far with nothing between', plural: 'reach far with nothing between'},
        'Tools reaching other machines or the outside world with nothing between the agent and the effect.', 'modified'),
    ]
  },
}

/** A list field as pills: in the diff, what came and went; otherwise as it is. */
function listPills(item: Item, field: string): PillItem[] {
  const now = ((item.data[field] as string[] | undefined) ?? [])
  const was = item.was(field)
  if (!was) return now.map(v => ({key: v, label: <Identifier>{v}</Identifier>}))
  const before = (was.before as string[] | undefined) ?? [], after = (was.after as string[] | undefined) ?? []
  return [
    ...after.map(v => ({key: v, label: <Identifier>{v}</Identifier>, change: before.includes(v) ? ('unchanged' as const) : ('added' as const)})),
    ...before.filter(v => !after.includes(v)).map(v => ({key: `-${v}`, label: <Identifier>{v}</Identifier>, change: 'removed' as const})),
  ]
}

/** A teacher link as a chip: the section or tool that names this one, selectable as the relationship. */
function linkItem(link: Link, view: ToolView): Item {
  const teacher = view.item(link.from)
  return {
    id: link.id, kind: link.kind, label: teacher?.label ?? link.from, data: {extension: teacher?.data.extension, kind: teacher?.kind},
    confidence: undefined, change: link.change, row: link.row, was: () => undefined,
  }
}

function ToolRow({tool, view, props, categories, wide}: {tool: Item; view: ToolView; props: RendererProps; categories: ReturnType<typeof useCategories>; wide: boolean}) {
  const emphasis = emphasisOf(props, tool)
  const changed = view.diff && tool.change !== 'unchanged' && emphasis > 0.01
  const teachers = view.links.filter(l => l.kind === 'teaches' && l.to === tool.id)
  const gate = tool.was('gate')
  const row = tool.was('row')
  const far = exposed({...tool.data, effect: 'act'})
  return (
    <div
      className="pk-region"
      data-entity-id={tool.id}
      data-projections-unit=""
      {...(changed ? changeMark(tool.change) : {})}
      style={{
        ['--emphasis' as string]: emphasis,
        display: 'grid',
        gridTemplateColumns: wide ? 'minmax(9rem, 1fr) minmax(0, 1.6fr) minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
        gap: token.space(3),
        padding: token.space(3),
        borderTop: `${token.var('border-width')} solid ${token.color('border-muted')}`,
      }}
    >
      <Stack gap={1}>
        <button
          type="button"
          aria-pressed={props.selectedId === tool.id}
          onClick={() => props.onSelect(tool.id)}
          style={{all: 'unset', cursor: 'pointer'}}
        >
          <Text weight="semibold"><Identifier className="pk-diff-text">{tool.label}</Identifier></Text>
        </button>
        <Text size="xs" tone="muted">{tool.data.audience === 'ego' ? "Ego's thread" : 'Any thread'} · reaches {(REACH_LABEL[String(tool.data.reach)] ?? String(tool.data.reach)).toLowerCase()}</Text>
        <ChangeStatus change={tool.row} emphasis={view.marked ? emphasis : 0} />
      </Stack>
      <Lane title="Taught by" empty="Only its own description">
        {teachers.length > 0 && (
          <Chips label={`What teaches ${tool.label}`}>
            {teachers.map(link => {
              const item = linkItem(link, view)
              return (
                <Chip
                  key={link.key}
                  item={item}
                  selected={props.selectedId === link.id}
                  onSelect={props.onSelect}
                  emphasis={emphasisOf(props, item)}
                  marked={view.marked}
                  categories={categories}
                  category={String(item.data.extension)}
                  quiet={item.data.kind === 'tool'}
                  description={`${TEACHERS[String(item.data.kind)] ?? 'Teacher'} that names ${tool.label}`}
                />
              )
            })}
          </Chips>
        )}
      </Lane>
      <Lane title="Runs" empty="Nothing it closes over">
        {listPills(tool, 'calls').length > 0 && <ChangePills items={listPills(tool, 'calls')} label={`What ${tool.label} calls`} />}
        {listPills(tool, 'dispatches').length > 0 && <ChangePills items={listPills(tool, 'dispatches')} label={`Actions ${tool.label} dispatches`} />}
      </Lane>
      <Lane title="Between it and its effect">
        <Text size="sm" tone={far ? 'flag' : 'default'}>
          {gate ? <ValueChange layout="inline" before={GATE_LABEL[String(gate.before)] ?? String(gate.before)} after={GATE_LABEL[String(gate.after)] ?? String(gate.after)} /> : GATE_LABEL[String(tool.data.gate)] ?? String(tool.data.gate)}
        </Text>
      </Lane>
      <Lane title="Drawn as">
        <Text size="sm">
          {row
            ? <ValueChange layout="inline" before={row.before ? `${row.before}'s row` : 'a plain row'} after={row.after ? `${row.after}'s row` : 'a plain row'} />
            : tool.data.row ? <><Identifier>{String(tool.data.row)}</Identifier>'s row</> : 'A plain row'}
        </Text>
      </Lane>
    </div>
  )
}

const extensionOf = (e: {data?: Record<string, unknown>}) => e.data?.extension as string | undefined

export function View(props: RendererProps) {
  const view = useView(props)
  const categories = useCategories(props, extensionOf, 'Extension')
  const folds = useFolds(props.scope)
  const tools = view.items.filter(i => i.kind === 'tool')
  if (!tools.length) return <EmptyDomain>This extraction has no tools.</EmptyDomain>
  const wide = (props.viewport?.width ?? 1200) >= 900
  const extensions = [...new Set(tools.map(t => String(t.data.extension)))].sort()
  const teachers = view.items.filter(i => i.kind !== 'tool').sort((a, b) => a.label.localeCompare(b.label))
  const extensionsShown = folds.shown && new Set(extensions.filter(ext => tools.some(t => t.data.extension === ext && folds.shown!.has(t.id))).map(ext => `ext:${ext}`))
  return (
    <ContentView>
      <Stack gap={4}>
        {/* Under the Changes scope, extensions with nothing in scope fold together, and so do unchanged tools in one that has. */}
        {folds.draw(folds.fold(extensions, ext => `ext:${ext}`, extensionsShown), ext => {
          const rows = tools.filter(t => t.data.extension === ext).sort((a, b) => a.label.localeCompare(b.label))
          return (
            <Group key={ext} title={ext} titleFont="code" holdsChanges={rows.some(t => t.change !== 'unchanged')}>
              {folds.draw(folds.fold(rows, t => t.id, extensionsShown?.has(`ext:${ext}`) ? folds.shown : undefined), tool => (
                <ToolRow key={tool.id} tool={tool} view={view} props={props} categories={categories} wide={wide} />
              ), 'tools')}
            </Group>
          )
        }, 'extensions')}
        {teachers.length > 0 && (
          <Group title="What teaches the tools" meta="Prompt sections and instructions that name one" padded>
              <Chips label="Teachers">
                {folds.draw(folds.fold(teachers, t => t.id), t => (
                  <Chip
                    key={t.id} item={t} selected={props.selectedId === t.id} onSelect={props.onSelect} emphasis={emphasisOf(props, t)}
                    marked={view.marked} categories={categories} category={String(t.data.extension)}
                    description={`${TEACHERS[t.kind] ?? t.kind} of ${t.data.extension}`}
                  />
                ), 'teachers', 'li')}
              </Chips>
          </Group>
        )}
      </Stack>
    </ContentView>
  )
}
