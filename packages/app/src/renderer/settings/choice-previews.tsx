// Small drawings of what a choice's options look like, for the settings where words alone can't say it: each option's
// schematic, drawn in the theme's colours (app.css's .choice-preview), above its name in Settings' option cards.
import type { ReactNode } from 'react'
import { PANE_LAYOUT, THREAD_DETAIL, type ThreadDetail } from '../../shared/app-settings.ts'
import { intentColor, INTENTS_SETTING } from '../intents.tsx'

const W = 120
const H = 72

function Frame({ children }: { children: ReactNode }) {
  return (
    <svg className="choice-preview" viewBox={`0 0 ${W} ${H}`} aria-hidden focusable="false">
      <rect className="cp-window" x=".5" y=".5" width={W - 1} height={H - 1} rx="6" />
      {children}
      <rect className="cp-window-edge" x=".5" y=".5" width={W - 1} height={H - 1} rx="6" />
    </svg>
  )
}

/** A line of text, `width` long. */
const Text = ({ x, y, width, kind = 'line' }: { x: number; y: number; width: number; kind?: 'line' | 'strong' | 'add' | 'del' }) =>
  <rect className={`cp-${kind}`} x={x} y={y} width={width} height="2.5" rx="1.25" />

/** A diff's lines from `y`: context, removed and added, as `rows` says (c, -, +). */
function Hunk({ x, y, width, rows }: { x: number; y: number; width: number; rows: string }) {
  return (
    <g>
      {[...rows].map((row, i) => {
        const top = y + i * 5
        const kind = row === '+' ? 'add' : row === '-' ? 'del' : 'line'
        return (
          <g key={i}>
            {kind !== 'line' && <rect className={`cp-${kind}-bg`} x={x - 2} y={top - 1.25} width={width + 4} height="5" />}
            <Text x={x} y={top} width={width * (0.45 + ((i * 37) % 50) / 100)} kind={kind} />
          </g>
        )
      })}
    </g>
  )
}

/** A file's header in a diff: its name, and its +N −N. */
const FileHead = ({ x, y, width }: { x: number; y: number; width: number }) => (
  <g>
    <rect className="cp-file" x={x} y={y} width={width} height="7" rx="1.5" />
    <Text x={x + 3} y={y + 2.25} width={width * 0.4} kind="strong" />
    <Text x={x + width - 15} y={y + 2.25} width={5} kind="add" />
    <Text x={x + width - 8} y={y + 2.25} width={5} kind="del" />
  </g>
)

/** The settings whose options have drawings, by key; each option's by its value. */
export const CHOICE_PREVIEWS: Record<string, Record<string, ReactNode>> = {
  [INTENTS_SETTING]: {
    off: (
      <Frame>
        <FileHead x={8} y={7} width={104} />
        <Hunk x={12} y={18} width={90} rows="c-++c" />
        <FileHead x={8} y={44} width={104} />
        <Hunk x={12} y={55} width={90} rows="c+c" />
      </Frame>
    ),
    cards: (
      <Frame>
        {[0, 1, 2].map((i) => {
          const y = i === 0 ? 6 : 31 + (i - 1) * 18
          const height = i === 0 ? 22 : 14
          return (
            <g key={i}>
              <rect className="cp-card" x="8" y={y} width="104" height={height} rx="3" />
              <rect style={{ fill: intentColor(i) }} x="8" y={y} width="3" height={height} rx="1.5" />
              <Text x={15} y={y + 4} width={i === 1 ? 40 : 52} kind="strong" />
              <Text x={15} y={y + 9} width={i === 2 ? 58 : 74} />
              {i === 0 && <><rect className="cp-add-bg" x="15" y={y + 14} width="92" height="5" /><Text x={17} y={y + 15.25} width={50} kind="add" /></>}
            </g>
          )
        })}
      </Frame>
    ),
    outline: (
      <Frame>
        <rect className="cp-side" x="1" y="1" width="34" height={H - 2} rx="5" />
        <line className="cp-rule" x1="35" y1="1" x2="35" y2={H - 1} />
        {[0, 1, 2].map((i) => (
          <g key={i}>
            <circle style={{ fill: intentColor(i) }} cx="9" cy={11 + i * 12} r="3.5" />
            <text className="cp-number" x="9" y={11 + i * 12 + 1.6} textAnchor="middle">{i + 1}</text>
            <Text x={15} y={9.75 + i * 12} width={i === 1 ? 12 : 15} kind={i === 0 ? 'strong' : 'line'} />
          </g>
        ))}
        <rect className="cp-selected" x="4" y="5" width="28" height="12" rx="3" />
        <rect style={{ fill: intentColor(0) }} x="40" y="7" width="2" height="24" rx="1" />
        <Hunk x={46} y={8} width={64} rows="c-++c" />
        <rect style={{ fill: intentColor(1) }} x="40" y="37" width="2" height="14" rx="1" />
        <Hunk x={46} y={38} width={64} rows="c+c" />
        <rect style={{ fill: intentColor(2) }} x="40" y="56" width="2" height="10" rx="1" />
        <Hunk x={46} y={57} width={64} rows="-c" />
      </Frame>
    ),
  },
  [THREAD_DETAIL]: {
    quiet: <ThreadPreview detail="quiet" />,
    standard: <ThreadPreview detail="standard" />,
    detailed: <ThreadPreview detail="detailed" />,
  },
  [PANE_LAYOUT]: {
    scroll: (
      <Frame>
        <Thread />
        <rect className="cp-pane" x="45" y="6" width="38" height="60" rx="3" />
        <Text x={49} y={10} width={18} kind="strong" />
        <Hunk x={49} y={18} width={28} rows="c-+c+" />
        {/* Past the window's edge: scrolled to. */}
        <rect className="cp-pane" x="87" y="6" width="38" height="60" rx="3" />
        <Text x={91} y={10} width={14} kind="strong" />
        <Text x={91} y={18} width={24} />
        <Text x={91} y={23} width={20} />
        <path className="cp-arrow" d="M100 55 h10 m-3 -3 l3 3 l-3 3" />
      </Frame>
    ),
    stack: (
      <Frame>
        <Thread />
        <rect className="cp-pane" x="45" y="6" width="69" height="60" rx="3" />
        <rect className="cp-tab is-current" x="48" y="9" width="20" height="7" rx="2" />
        <rect className="cp-tab" x="70" y="9" width="18" height="7" rx="2" />
        <rect className="cp-tab" x="90" y="9" width="18" height="7" rx="2" />
        <Hunk x={51} y={22} width={56} rows="c-++c+c" />
      </Frame>
    ),
  },
}

/** The same question and reply, with more of the work between them. */
function ThreadPreview({ detail }: { detail: ThreadDetail }) {
  const expanded = detail === 'detailed'
  const rows = detail === 'quiet' ? [32] : [52, 40]
  return (
    <Frame>
      <rect className="cp-bubble" x="56" y="6" width="54" height="10" rx="5" />
      <Text x={62} y={10} width={40} />
      {rows.map((width, i) => (
        <g key={i} transform={`translate(11 ${22 + i * (expanded ? 16 : 9)})`}>
          <path className="cp-arrow" d={expanded ? 'M0 0 l2 2 l2 -2' : 'M1 -1 l2 2 l-2 2'} />
          <Text x={8} y={0} width={width} kind="strong" />
          {expanded && <Text x={14} y={6} width={width + 12} />}
        </g>
      ))}
      {detail !== 'quiet' && (
        <g transform={`translate(11 ${expanded ? 51 : 40})`}>
          <circle className="cp-tab is-current" cx="2" cy="1" r="2" />
          <Text x={8} y={0} width={28} />
        </g>
      )}
      <g transform={`translate(11 ${detail === 'quiet' ? 33 : expanded ? 59 : 49})`}>
        <Text x={0} y={0} width={87} kind="strong" />
        <Text x={0} y={5} width={61} kind="strong" />
      </g>
    </Frame>
  )
}

/** A thread's column, at the left: its messages. */
function Thread() {
  return (
    <g>
      <rect className="cp-thread" x="6" y="6" width="35" height="60" rx="3" />
      <rect className="cp-bubble" x="20" y="10" width="17" height="6" rx="3" />
      <Text x={10} y={21} width={26} />
      <Text x={10} y={26} width={22} />
      <Text x={10} y={31} width={25} />
      <rect className="cp-bubble" x="16" y="38" width="21" height="6" rx="3" />
      <Text x={10} y={49} width={24} />
      <rect className="cp-composer" x="9" y="56" width="29" height="7" rx="2.5" />
    </g>
  )
}
