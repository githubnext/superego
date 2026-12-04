// Superego's mark: the app's logo (app/resources/superego.svg), the halo over the head, in the text's colour. Where
// Superego itself is meant: its row at the sidebar's foot, its agent's welcome.
export function SuperegoMark({ size = 15, className }: { size?: number; className?: string; 'aria-hidden'?: boolean }) {
  return (
    <svg className={className} viewBox="27.45 19.6 51.1 58.4" width={size} height={size} aria-hidden>
      <path transform="rotate(-14 53 31)" fill="currentColor" fillRule="evenodd" d="M28.5 31 a24.5 9.5 0 1 0 49.0 0 a24.5 9.5 0 1 0 -49.0 0 Z M33.5 31 a19.5 4.5 0 1 0 39.0 0 a19.5 4.5 0 1 0 -39.0 0 Z" />
      <circle cx="50" cy="62" r="16" fill="currentColor" />
    </svg>
  )
}
