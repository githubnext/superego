import type { HTMLAttributes, ReactNode } from 'react'
import type { Icon } from './icons.tsx'

/** A callout’s tone, optional icon, secondary line, trailing metadata and actions. Use `as="summary"` inside `details`. */
export type CalloutProps = HTMLAttributes<HTMLElement> & {
  as?: 'div' | 'summary'
  tone?: 'info' | 'neutral' | 'success' | 'warn' | 'error'
  icon?: Icon
  detail?: ReactNode
  metadata?: ReactNode
  /** Buttons below the message. */
  actions?: ReactNode
}

/** A tinted message with optional actions below its text. Pass `role="alert"` only for urgent updates. */
export function Callout({ as: Root = 'div', tone = 'info', icon: Icon, detail, metadata, actions, children, className = '', ...props }: CalloutProps) {
  const Part = Root === 'summary' ? 'span' : 'div'
  return (
    <Root {...props} className={`superego-callout superego-callout--${tone} ${className}`}>
      {Icon && <Icon className="superego-callout__icon" size={16} weight="bold" aria-hidden />}
      <Part className="superego-callout__body">
        {children}
        {detail != null && <Part className="superego-callout__detail">{detail}</Part>}
        {actions && <Part className="superego-callout__actions">{actions}</Part>}
      </Part>
      {metadata != null && <Part className="superego-callout__metadata">{metadata}</Part>}
    </Root>
  )
}
