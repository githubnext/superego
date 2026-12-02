// Pieces the tool-surface renderers share, over the kit's: a chip for an item (the kit's Chip, given the item's change
// and category), a labelled lane, a value that shows its change, and the panel that tells a selected item in full.
import { Children, useLayoutEffect, useRef, type ReactNode } from "react";
import { formatValue, token } from "@githubnext/projections/kit";
import {
  Chip as KitChip,
  Identifier,
  Inline,
  Stack,
  Text,
  ValueChange,
} from "@githubnext/projections/kit/react";
import type { Item } from "./model.js";
import type { ExtensionCategories } from "./palette.js";

export interface ChipProps {
  item: Item;
  selected: boolean;
  onSelect: (id: string) => void;
  emphasis: number;
  /** Says the chip's change, painted in its hue and in words in a status tab. */
  marked: boolean;
  categories?: ExtensionCategories;
  category?: string;
  /** A lesser item (one that only reads, a cost known only in part): the kit's `quiet` tone. */
  quiet?: boolean;
  /** A domain flag that isn't a change: the kit's `flag` tone. */
  flag?: boolean;
  /** What follows the name: a count, a note. */
  children?: ReactNode;
  /** What the chip says to assistive technology beyond its name and status. */
  description?: string;
}

/** One item as the kit's chip: a unit of its own, its category dot, and its change painted and in a status tab. */
export function Chip({
  item,
  selected,
  onSelect,
  emphasis,
  marked,
  categories,
  category,
  quiet,
  flag,
  children,
  description,
}: ChipProps) {
  const changed = marked && item.change !== "unchanged";
  const dotted = categories && category ? category : undefined;
  // The kit's chip draws its dot unmarked, unlike its Swatch: mark it `data-projections-category`, so the renderer
  // checks read it as a category's color rather than change paint (the palette ranks over both revisions).
  const holder = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const dot = holder.current?.querySelector(".pk-chip-dot");
    if (dot && dotted) dot.setAttribute("data-projections-category", dotted);
  });
  return (
    <span ref={holder} style={{ display: "contents" }}>
      <KitChip
        id={item.id}
        unit
        selected={selected}
        onSelect={onSelect}
        label={item.label}
        {...(changed ? { change: item.change } : {})}
        {...(categories && category ? { dot: categories.color(category) } : {})}
        // In a comparison every chip carries its status, so each keeps its tab's width whether or not it's shown.
        {...(marked ? { status: item.row, emphasis } : {})}
        tone={flag ? "flag" : quiet ? "quiet" : "default"}
        {...(description ? { description } : {})}
      >
        {/* Children that are all false would still get an empty trailing label, which sets the chip's text off centre. */}
        {Children.toArray(children).length ? children : undefined}
      </KitChip>
    </span>
  );
}

/**
 * Chips in a wrapping list (the kit's `pk-chips` items), with room under every line for a chip's status tab. Not
 * `<Chips tabs>`: its gaps come from the tab's height (18px), off the space scale the spacing check holds them to.
 */
export function Chips({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <ul
      className="pk-chips"
      aria-label={label}
      style={{
        rowGap: token.space(6),
        columnGap: token.space(2),
        paddingBottom: token.space(5),
      }}
    >
      {Children.map(children, (child) =>
        child === null || child === undefined || child === false ? null : (
          <li className="pk-chip-item">{child}</li>
        ),
      )}
    </ul>
  );
}

/** A labelled part of a row: its name above, small and muted, then what it holds (or `empty`, said in words). */
export function Lane({
  title,
  children,
  empty,
}: {
  title: string;
  children?: ReactNode;
  empty?: string;
}) {
  const has = Array.isArray(children)
    ? children.some(Boolean)
    : Boolean(children);
  return (
    <Stack gap={1}>
      <Text size="xs" tone="muted">
        {title}
      </Text>
      {has ? (
        children
      ) : (
        <Text size="sm" tone="subtle">
          {empty ?? "—"}
        </Text>
      )}
    </Stack>
  );
}

/** A value as it is, or its change while the comparison changed it. */
export function Diffed({
  item,
  field,
  format = formatValue,
}: {
  item: Item;
  field: string;
  format?: (value: unknown) => string;
}) {
  const was = item.was(field);
  if (was)
    return (
      <ValueChange
        layout="inline"
        before={was.before === undefined ? undefined : format(was.before)}
        after={was.after === undefined ? undefined : format(was.after)}
      />
    );
  return <>{format(field === "label" ? item.label : item.data[field])}</>;
}

/** The selected item in full: its name, kind and what the renderer says of it. */
export function Detail({
  item,
  kind,
  children,
}: {
  item: Item | undefined;
  kind?: string;
  children?: ReactNode;
}) {
  if (!item) return null;
  return (
    <Stack gap={2}>
      <Inline gap={2} align="baseline">
        <Text weight="semibold">
          <Identifier>{item.label}</Identifier>
        </Text>
        <Text size="sm" tone="muted">
          {kind ?? item.kind}
        </Text>
      </Inline>
      {children}
    </Stack>
  );
}

/** Long text as prose, or its change as before and after. */
export function TextChange({ item, field }: { item: Item; field: string }) {
  const was = item.was(field);
  const body = (value: unknown) => (
    <span style={{ whiteSpace: "pre-wrap" }}>{String(value ?? "")}</span>
  );
  if (was)
    return (
      <ValueChange
        layout="stacked"
        before={was.before === undefined ? undefined : body(was.before)}
        after={was.after === undefined ? undefined : body(was.after)}
      />
    );
  return <Text size="sm">{body(item.data[field])}</Text>;
}
