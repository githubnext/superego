// Clip 5's turns: asked for a pomodoro timer, the agent makes it an extension of the user's own profile (the command
// line's scaffold, then its pane written), loads it, and opens it beside the thread. The thread works in the profile's
// folder, so its paths read as the profile's.
import { call, finish, start, text, turn } from './turns.mjs'

/** The user's yes, to open it. */
export const YES = 'Yes, open it.'
export const ASK = 'Add a pomodoro timer beside my threads: 25 minutes, a ring that counts down, and Start.'

/** The pane the agent writes: a ring that counts down 25 minutes. */
export const POMODORO = `// A pomodoro timer: 25 minutes of focus, the outer ring counting them down, the inner one each minute's seconds.
import { useEffect, useState } from 'react'
import { ClockIcon, defineUiExtension, PaneHeader, PaneNote } from 'superego/ui'

const FOCUS = 25 * 60

function Pomodoro() {
  const [left, setLeft] = useState(FOCUS)
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (!running) return
    const tick = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000)
    return () => clearInterval(tick)
  }, [running])
  const ring = (r: number, part: number, className: string) => {
    const round = 2 * Math.PI * r
    return <circle cx="110" cy="110" r={r} className={className} strokeDasharray={round} strokeDashoffset={round * (1 - part)} />
  }
  const clock = \`\${Math.floor(left / 60)}:\${String(left % 60).padStart(2, '0')}\`
  return (
    <div className="pomodoro">
      <PaneHeader><PaneNote>{running ? 'Focus' : left < FOCUS ? 'Paused' : 'Ready'}</PaneNote></PaneHeader>
      <div className="pomodoro__dial">
        <svg viewBox="0 0 220 220">
          {ring(96, 1, 'pomodoro__track')}
          {ring(96, left / FOCUS, 'pomodoro__minutes')}
          {ring(80, (left % 60 || 60) / 60, 'pomodoro__seconds')}
        </svg>
        <div className="pomodoro__clock">{clock}</div>
      </div>
      <button className="pomodoro__go" onClick={() => setRunning(!running)}>{running ? 'Pause' : 'Start'}</button>
    </div>
  )
}

export default defineUiExtension({
  name: 'pomodoro', version: '0.1.0', api: '^5.80', title: 'Pomodoro',
  setup(superego) {
    superego.pane('pomodoro', { title: 'Pomodoro', icon: ClockIcon, menu: true, component: Pomodoro })
    superego.style(\`
      .pomodoro { display: flex; flex-direction: column; align-items: center; gap: 28px; padding: 56px 24px; }
      .pomodoro__dial { position: relative; width: 240px; height: 240px; }
      .pomodoro__dial svg { width: 100%; height: 100%; transform: rotate(-90deg); }
      .pomodoro circle { fill: none; stroke-linecap: round; transition: stroke-dashoffset 1s linear; }
      .pomodoro__track { stroke: var(--superego-line); stroke-width: 12; }
      .pomodoro__minutes { stroke: #e0533d; stroke-width: 12; }
      .pomodoro__seconds { stroke: color-mix(in srgb, #e0533d 45%, transparent); stroke-width: 4; }
      .pomodoro__clock { position: absolute; inset: 0; display: grid; place-items: center; font: 600 46px/1 var(--superego-font); font-variant-numeric: tabular-nums; }
      .pomodoro__go { padding: 9px 30px; border: 0; border-radius: 999px; background: #e0533d; color: white; font: 600 15px var(--superego-font); }
    \`)
  },
})
`

export const turns = [
  turn(ASK, [text("I'll make it an extension of your own profile, so it's there in every thread."), call('bash', { command: 'superego extension new pomodoro --ui --user' })]),
  turn(ASK, [call('write', { path: 'pomodoro/ui.tsx', content: POMODORO })]),
  turn(ASK, [call('bash', { command: 'superego extension reload --user' })]),
  turn(ASK, [text("It's in your profile now, as `pomodoro/ui.tsx`, and loaded: no restart. Shall I open it beside this thread?")]),
  turn(ASK, [start('Opening your timer'), call('pane_open', { kind: 'pomodoro' })]),
  turn(ASK, [finish('Beside this thread.')]),
  turn(ASK, [text("Here it is: **Start** begins 25 minutes of focus, and the ring counts them down. It's in every thread from now on.")]),
]
