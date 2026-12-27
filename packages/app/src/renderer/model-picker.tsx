// The model menu: a button showing the model, and a list to pick another from, with a search field. The user's favourite
// models first (those that can't be used here greyed, with why), then every other model of the signed-in providers,
// by provider; where asked for (`agents`), other kinds of agent's (Claude Agent's) between the two, a group each, which
// start a thread on that kind. A star on each row (shown on the row pointed at or highlighted, and on the favourites) stars or unstars
// it; so does ⌘D (Ctrl+D) on the highlighted row. The list is laid out as it opens: a model starred or unstarred keeps its
// place until it's opened again, so a star clicked by mistake is undone where it was.
import { useMemo, useRef, useState } from 'react'
import { summarizeAgentCapabilities, type AgentCapability, type AgentCapabilityState, type ModelCatalog } from '@superegotools/protocol'
import { BaseUI, CaretDownIcon, popupFocus, StarIcon, usePortalAttributes } from '@superegotools/ui'
import { keyLabel } from '../shared/shortcuts.ts'

const { Combobox } = BaseUI

/** The key that stars or unstars the highlighted model. */
export const STAR_KEYS = 'mod+d'

/** `catalog` with `next` as its favourites, as the daemon will have them once it's told: to show at once. */
export function withFavourites(catalog: ModelCatalog, next: string[]): ModelCatalog {
  const known = new Map([...catalog.models, ...catalog.favourites ?? []].map((m) => [m.value, m]))
  return { ...catalog, favourites: next.flatMap((value) => { const m = known.get(value); return m ? [{ value, label: m.label, group: m.group, ...('unavailable' in m && m.unavailable ? { unavailable: m.unavailable } : {}) }] : [] }) }
}

type Row = {
  value: string | null; label: string; group: string; unavailable?: string; starred: boolean; kind?: string
  capabilityState?: AgentCapabilityState; capabilityBadge?: string; capabilityReason?: string
}
type Group = {
  group: string; items: Row[]; about?: string
  capabilityState?: AgentCapabilityState; capabilityBadge?: string; capabilityGaps?: AgentCapability[]
}
type Favourite = NonNullable<ModelCatalog['favourites']>[number]

export type ModelPickerAgents =
  | 'all'
  | 'none'
  | { only: string }
  | { allow: readonly string[]; native?: boolean }

/**
 * The list's groups: the default (`nullLabel`), the favourites, other kinds of agent's (`agents`), then each provider's.
 * `placed`: the favourites as they were when the list opened, which say where each row goes (the favourites' group, or
 * its provider's), while its star says whether it's starred now: a star never moves a row while the list is open.
 */
export function modelGroups(catalog: ModelCatalog, { nullLabel, agents, where, abouts, placed = catalog.favourites ?? [], starred: heading = 'Favourites' }: {
  nullLabel?: string | undefined; agents?: ModelPickerAgents | undefined; where?: string | undefined; abouts?: Readonly<Record<string, string>> | undefined; placed?: readonly Favourite[]; starred?: string | undefined
}): Group[] {
  const starred = new Set((catalog.favourites ?? []).map((f) => f.value))
  const atTop = new Set(placed.map((f) => f.value))
  const out: Group[] = []
  if (nullLabel !== undefined) out.push({ group: '', items: [{ value: null, label: nullLabel, group: '', starred: false }] })
  const showNative = !agents || agents === 'all' || agents === 'none' || ('allow' in agents && Boolean(agents.native))
  const allowedKinds: ReadonlySet<string> | 'all' | undefined =
    !agents || agents === 'none'
      ? undefined
      : agents === 'all'
        ? 'all'
        : 'only' in agents
          ? new Set([agents.only])
          : new Set(agents.allow)
  if (showNative && placed.length) out.push({ group: heading, items: placed.map((f) => ({ ...f, starred: starred.has(f.value) })) })
  // Other kinds of agent next: few, and a choice of their own.
  if (allowedKinds) for (const menu of catalog.agents ?? []) {
    if (allowedKinds !== 'all' && !allowedKinds.has(menu.kind)) continue
    const summary = menu.unavailable ? undefined : summarizeAgentCapabilities(menu.capabilities)
    const degraded = summary && summary.state !== 'healthy' ? summary : undefined
    const capabilityReason = degraded ? degraded.gaps.map((g) => g.reason ?? g.label).join(' ') : undefined
    out.push({
      group: menu.title,
      about: [menu.description && where ? `${menu.description} ${where}` : menu.description, menu.unavailable].filter(Boolean).join(' · '),
      ...(degraded ? { capabilityState: degraded.state, capabilityBadge: degraded.badge, capabilityGaps: degraded.gaps } : {}),
      items: menu.models.map((m) => ({
        value: m.value, label: m.label, group: menu.title, starred: false, kind: menu.kind,
        ...(menu.unavailable ? { unavailable: menu.unavailable } : {}),
        ...(degraded ? { capabilityState: degraded.state, capabilityBadge: degraded.badge, ...(capabilityReason ? { capabilityReason } : {}) } : {}),
      })),
    })
  }
  if (showNative) {
    const byProvider = new Map<string, Row[]>()
    for (const model of catalog.models) {
      if (atTop.has(model.value)) continue
      byProvider.set(model.group, [...byProvider.get(model.group) ?? [], { value: model.value, label: model.label, group: model.group, starred: starred.has(model.value) }])
    }
    for (const [group, items] of byProvider) out.push({ group, items, ...(abouts?.[group] ? { about: abouts[group] } : {}) })
  }
  return out
}

/**
 * Pick a model from `catalog`: `value` is `provider/model`, or null for `nullLabel` (the default), listed first when
 * given. `onStar` stars or unstars a model (the new favourites, in order); without it, there are no stars. `agents`:
 * other kinds of agent's models too (`ModelCatalog.agents`, never starred), each kind's group said to run `where`
 * ("on this Mac"): all of them (`all`), or one kind's alone, without the providers' (a profile of that kind's picked).
 * `starred`: what the favourites' group is called ("Favourites"). `trigger`: its button's own class, in place of a
 * field's or a chip's (an extension's pill); `side`: where the list opens (below, unless there's no room). `fit`: the field
 * as wide as the longest name it offers, not its column's. `abouts`, `note`: what's said of a provider, and under the list.
 */
export function ModelPicker({ catalog, value, onChange, onStar, nullLabel, label, disabled, placeholder, agents, where, chip, nullShown, starred, trigger, side = 'bottom', showBadge = true, fit = false, abouts, note }: {
  catalog: ModelCatalog | undefined
  value: string | null
  onChange(value: string | null): void
  onStar?(favourites: string[]): void
  nullLabel?: string
  label: string
  disabled?: boolean
  /** What the button says with no model to show (none chosen and no `nullLabel`, or no catalog yet): "Loading…". */
  placeholder?: string
  agents?: ModelPickerAgents
  where?: string | undefined
  /** Its button a quiet chip, as the composer's own controls are (under a draft's composer), not a field. */
  chip?: boolean
  /** What the button says for `nullLabel`'s pick, where that's shorter (the default model's name alone). */
  nullShown?: string | undefined
  starred?: string
  trigger?: string
  side?: 'top' | 'bottom'
  /** Show the agent kind's capability badge on the trigger button (false where the title bar already shows it). */
  showBadge?: boolean
  fit?: boolean
  /** A line under a provider's name, by its group (where its key is from, for a place's models). */
  abouts?: Readonly<Record<string, string>>
  /** Said under the list: why there's no more in it. */
  note?: string
}) {
  const marked = usePortalAttributes()
  const popup = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const highlighted = useRef<Row | undefined>(undefined)
  const favourites = catalog?.favourites ?? []

  // The favourites as the list opened (none while it's shut): where the rows go until it's opened again.
  const [placed, setPlaced] = useState<readonly Favourite[]>()
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const toggleGroupNote = (group: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(group)) next.delete(group)
      else next.add(group)
      return next
    })
  }
  const agentsKey = !agents || typeof agents === 'string'
    ? agents
    : 'only' in agents
      ? `only:${agents.only}`
      : `allow:${agents.native ? '1' : '0'}:${agents.allow.join(',')}`
  const groups = useMemo<Group[]>(() => catalog ? modelGroups(catalog, { nullLabel, agents, where, starred, abouts, ...(placed ? { placed } : {}) }) : [],
    [catalog, nullLabel, agentsKey, where, placed, starred, abouts])

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return groups
    const matches = (row: Row) => row.value !== null && words.every((word) => `${row.label} ${row.value} ${row.group}`.toLowerCase().includes(word))
    return groups.map((g) => ({ ...g, items: g.items.filter(matches) })).filter((g) => g.items.length)
  }, [groups, query])

  const star = (row: Row) => {
    if (!onStar || row.value === null) return
    const values = favourites.map((f) => f.value)
    onStar(row.starred ? values.filter((v) => v !== row.value) : [...values, row.value])
  }

  const current = groups.flatMap((g) => g.items).find((row) => row.value === value)
  // Another kind's model says whose it is: "Claude Agent · Opus" (and its quiet capability badge when degraded).
  const currentLabel = current && (current.kind ? `${current.group} · ${current.label}` : current.label)
  const shownLabel = (catalog && (value === null && nullShown !== undefined ? nullShown : currentLabel ?? value ?? nullLabel)) ?? placeholder ?? ''
  const triggerBadge = showBadge && value !== null && current?.capabilityBadge ? current.capabilityBadge : undefined
  // The two longest names it could show, which the field's sized to (as its pseudo-elements: no text of the button's).
  const widest = fit ? [...new Set([...groups.flatMap((g) => g.items.map((row) => row.kind ? `${row.group} · ${row.label}` : row.label)), shownLabel])]
    .sort((a, b) => b.length - a.length).slice(0, 2) : []
  const triggerTitle = current?.capabilityReason ? `${shownLabel} · ${current.capabilityBadge}: ${current.capabilityReason}` : trigger ? label : undefined
  return (
    <Combobox.Root<Row> items={groups} filteredItems={shown} autoHighlight
      value={current ?? null} onValueChange={(row) => { if (row && !row.unavailable) onChange(row.value) }}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(row) => row.label} itemToStringValue={(row) => row.value ?? ''}
      inputValue={query} onInputValueChange={setQuery} onOpenChange={(open) => { if (!open) { setQuery(''); setExpandedGroups(new Set()) } setPlaced(open ? favourites : undefined) }}
      onItemHighlighted={(row) => { highlighted.current = row }} disabled={disabled || !catalog}>
      <Combobox.Trigger
        className={trigger ?? (chip ? 'superego-button superego-button--ghost dock__action start-chip model-picker__chip' : 'superego-field superego-select model-picker__button')}
        aria-label={label}
        title={triggerTitle}
        data-capability-state={triggerBadge ? current?.capabilityState : undefined}>
        {chip || trigger ? (
          <>
            <span className="start-chip__text">{shownLabel}</span>
            {triggerBadge && <span className={`model-picker__badge model-picker__badge--${current?.capabilityState}`}>{triggerBadge}</span>}
            <CaretDownIcon size={9} aria-hidden />
          </>
        ) : (
          <span className="model-picker__button-content">
            {fit
              ? <span className="model-picker__fit" data-widest={widest[0]} data-wide={widest[1] ?? ''}><span className="model-picker__button-text">{shownLabel}</span></span>
              : <span className="model-picker__button-text">{shownLabel}</span>}
            {triggerBadge && <span className={`model-picker__badge model-picker__badge--${current?.capabilityState}`}>{triggerBadge}</span>}
          </span>
        )}
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner {...marked} className="superego-layer" side={side} align="start" sideOffset={6}>
          <Combobox.Popup ref={popup} className="superego-popover model-picker__popover" initialFocus={popupFocus(popup)}>
            <Combobox.Input className="superego-field" placeholder="Search models" aria-label={`Search ${label}`}
              onKeyDown={(e) => {
                if (!onStar || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'd' || !highlighted.current) return
                e.preventDefault()
                star(highlighted.current)
              }} />
            <Combobox.Empty className="model-picker__note">No models match</Combobox.Empty>
            <Combobox.List className="model-picker__list">
              {(group: Group) => {
                const alwaysVisible = group.capabilityState === 'tools-offline' || group.capabilityState === 'signed-out'
                const hasGaps = Boolean(group.capabilityGaps && group.capabilityGaps.length > 0)
                const noteVisible = hasGaps && (alwaysVisible || expandedGroups.has(group.group))
                const badgeTitle = group.capabilityGaps?.map((gap) => [gap.reason ?? gap.label, gap.remedy].filter(Boolean).join(' ')).join(' ')
                return (
                <Combobox.Group key={group.group} items={group.items} className="model-picker__group">
                  {group.group && (
                    <Combobox.GroupLabel className="model-picker__heading">
                      <span className="model-picker__heading-title">{group.group}</span>
                      {group.capabilityBadge && (
                        hasGaps && !alwaysVisible ? (
                          <button
                            type="button"
                            className={`model-picker__badge model-picker__badge--${group.capabilityState}`}
                            aria-expanded={noteVisible}
                            aria-label={`${group.group} ${group.capabilityBadge}: ${noteVisible ? 'hide' : 'show'} details`}
                            title={badgeTitle}
                            onPointerDown={(e) => { e.stopPropagation() }}
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleGroupNote(group.group) }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                e.stopPropagation()
                                toggleGroupNote(group.group)
                              }
                            }}
                          >
                            {group.capabilityBadge}
                          </button>
                        ) : (
                          <span
                            className={`model-picker__badge model-picker__badge--${group.capabilityState}`}
                            title={badgeTitle}
                          >
                            {group.capabilityBadge}
                          </span>
                        )
                      )}
                      {group.about && <span className={`model-picker__about ${abouts?.[group.group] === group.about ? 'model-picker__about--below' : ''}`}>{group.about}</span>}
                    </Combobox.GroupLabel>
                  )}
                  {noteVisible && group.capabilityGaps && (
                    <div className="model-picker__capability-note" data-capability-state={group.capabilityState}>
                      {group.capabilityGaps.map((gap) => (
                        <div key={gap.id} className="model-picker__capability-line">
                          {gap.reason ?? gap.label}
                          {gap.remedy ? ` ${gap.remedy}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                  <Combobox.Collection>
                    {(row: Row) => (
                      <Combobox.Item key={row.value ?? ''} value={row} disabled={Boolean(row.unavailable)}
                        className={`model-picker__item ${row.unavailable ? 'is-unavailable' : ''}`} title={row.unavailable}>
                        <span className="model-picker__label">
                          {row.label}
                          {row.unavailable && !row.kind ? <span className="model-picker__why">{row.unavailable}</span>
                            : group.group === (starred ?? 'Favourites') && row.group && <span className="model-picker__why">{row.group}</span>}
                        </span>
                        {onStar && row.value !== null && !row.kind && (
                          <button type="button" tabIndex={-1} className={`model-picker__star ${row.starred ? 'is-on' : ''}`}
                            aria-label={row.starred ? `Unstar ${row.label}` : `Star ${row.label}`} title={`${row.starred ? 'Unstar' : 'Star'} (${keyLabel(STAR_KEYS)})`}
                            onPointerDown={(e) => { e.preventDefault(); e.stopPropagation() }}
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); star(row) }}>
                            <StarIcon weight={row.starred ? 'fill' : 'regular'} />
                          </button>
                        )}
                      </Combobox.Item>
                    )}
                  </Combobox.Collection>
                </Combobox.Group>
                )
              }}
            </Combobox.List>
            {note && <div className="model-picker__note">{note}</div>}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}
