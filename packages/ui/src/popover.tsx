import type { ReactElement, ReactNode } from 'react'
import { Popover as Base } from '@base-ui/react/popover'
import { HOVER_DELAY } from './hover-card.tsx'
import { Tooltip, type TooltipKind } from './tooltip.tsx'
import { usePortalAttributes } from './portal.tsx'

/**
 * A popover (Base UI) anchored to `trigger`, portalled above everything, closing on Escape or a click outside. With
 * `tooltip`, the trigger says that while pointed at (a `tooltipKind` of tooltip: `detail` for more about a chip that
 * already says what it is). With `hover`, it opens while the trigger is pointed at too (a card
 * of what it is), as well as on a click.
 */
export function Popover({ trigger, children, open, onOpenChange, side = 'bottom', align = 'end', tooltip, tooltipKind, hover = false, className = '' }: {
  trigger: ReactElement; children: ReactNode; open?: boolean; onOpenChange?(open: boolean): void
  side?: 'top' | 'bottom' | 'left' | 'right'; align?: 'start' | 'center' | 'end'; tooltip?: ReactNode; tooltipKind?: TooltipKind; hover?: boolean; className?: string
}) {
  const marked = usePortalAttributes()
  const opener = <Base.Trigger render={trigger} {...(hover ? { openOnHover: true, delay: HOVER_DELAY } : {})} />
  return (
    <Base.Root {...(open !== undefined ? { open } : {})} onOpenChange={(next) => onOpenChange?.(next)}>
      {tooltip === undefined ? opener : <Tooltip content={tooltip} {...(tooltipKind ? { kind: tooltipKind } : {})} side={side}>{opener}</Tooltip>}
      <Base.Portal>
        <Base.Positioner {...marked} className="superego-layer" side={side} align={align} sideOffset={6}>
          <Base.Popup className={`superego-popover ${className}`}>{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  )
}
