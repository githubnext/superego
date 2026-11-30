import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Tooltip } from './tooltip.tsx'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost'; ref?: Ref<HTMLButtonElement> }

/**
 * A push button: `default`, `primary` (the one to press), `danger` (the one to press, and it destroys something: Delete,
 * Discard), or `ghost` (no box until hovered).
 */
export function Button({ variant = 'default', className = '', ...props }: Props) {
  return <button type="button" className={`superego-button superego-button--${variant} ${className}`} {...props} />
}

/**
 * A small square push button holding a glyph. Its `label` names it to a screen reader and in its tooltip, with `keys`
 * (the shortcut that does the same) as keycaps beside it; `tooltip` says something else there, or `false` for none
 * (where what's around it has its own).
 */
export function IconButton({ label, keys, tooltip, side = 'bottom', className = '', ...props }: Props & {
  label: string; keys?: string | undefined; tooltip?: ReactNode | false; side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  const button = <Button aria-label={label} className={`superego-icon-button ${className}`} {...props} />
  if (tooltip === false) return button
  return <Tooltip content={tooltip ?? label} keys={keys} side={side}>{button}</Tooltip>
}
