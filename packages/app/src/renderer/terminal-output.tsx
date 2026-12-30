// What a command printed, in its colours: lines that wrap, in the theme's terminal palette. An extension gives
// `<TerminalOutput>` the text; Processes, which keeps only the end of a long one, draws its `TerminalTail` line by line.
import { memo, useRef, type CSSProperties } from 'react'
import { appendTerminal, parseLine, terminalTail, type Run, type Style } from './terminal-text.ts'

const css = (style: Style): CSSProperties => {
  const [fg, bg] = style.inverse ? [style.bg ?? 'var(--superego-bg)', style.fg ?? 'var(--superego-text)'] : [style.fg, style.bg]
  return {
    color: fg, background: bg, fontWeight: style.bold ? 600 : undefined, opacity: style.dim ? 0.6 : undefined,
    fontStyle: style.italic ? 'italic' : undefined, textDecoration: style.underline ? 'underline' : undefined,
  }
}

/** One line, in a `.terminal-output`. Drawn again only for other `runs`. */
export const TerminalLine = memo(function TerminalLine({ runs }: { runs: Run[] }) {
  return <div>{runs.length ? runs.map((run, i) => <span key={i} style={css(run.style)}>{run.text}</span>) : '\u200b'}</div>
})

/** (API ^5.107) What `<TerminalOutput>` takes. */
export type TerminalOutputProps = {
  /** The output as printed, escape codes and all. Given again with more at its end, only what's new is parsed. */
  text: string
  className?: string
}

/**
 * (API ^5.107) Terminal output: colours and weights kept, other escape codes dropped, a line redrawn with `\r` (a progress
 * bar) as last drawn. As tall as its lines, all of them drawn: put it in what scrolls, and cut very long output.
 */
export function TerminalOutput({ text, className = '' }: TerminalOutputProps) {
  const kept = useRef({ text: '', tail: terminalTail() })
  if (!text.startsWith(kept.current.text)) kept.current = { text: '', tail: terminalTail() }
  const { tail } = kept.current
  appendTerminal(tail, text.slice(kept.current.text.length))
  kept.current.text = text
  return (
    <div className={`terminal-output superego-selectable ${className}`}>
      {tail.lines.map((runs, i) => <TerminalLine key={i} runs={runs} />)}
      {tail.pending && <TerminalLine runs={parseLine(tail.pending, tail.style).runs} />}
    </div>
  )
}
