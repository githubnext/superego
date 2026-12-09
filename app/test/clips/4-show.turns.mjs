// Clip 4's turns: asked for the booking confirmation card, the agent shows three looks of the real card side by side;
// picked, it asks to dial in the padding against a live preview; answered, it writes the card's stylesheet and shows the
// page in a Browser pane beside the thread. And the page.
import { call, finish, start, text, turn } from './turns.mjs'

export const ASK = 'Design the booking confirmation card.'
/** Where the clip serves Harbor's public/, for the Browser pane. */
export const PORT = 4331

// The card, as a template: its looks from the inputs.
const CARD = `<style>
.cc { margin: 0 auto; max-width: 280px; display: flex; flex-direction: column; gap: 6px; padding: {{pad}}; border-radius: {{radius}};
  background: var(--superego-raised); color: var(--superego-text); font: 13px/1.45 var(--superego-font);
  box-shadow: 0 0 0 .5px var(--superego-border), 0 8px 20px -8px rgb(0 0 0 / .28); }
.cc.quiet { box-shadow: 0 0 0 .5px var(--superego-border); }
.cc.tinted { background: color-mix(in srgb, var(--superego-accent) 10%, var(--superego-bg)); box-shadow: none; }
.tag { align-self: flex-start; font-size: 11px; font-weight: 600; color: var(--superego-accent); background: color-mix(in srgb, var(--superego-accent) 14%, transparent); padding: 1px 8px; border-radius: 999px; }
.title { font-size: {{size}}; font-weight: 650; letter-spacing: -.01em; line-height: 1.2; }
.body { color: var(--superego-muted); }
.btn { align-self: flex-start; margin-top: 4px; padding: 5px 12px; border-radius: 999px; background: var(--superego-accent); color: white; font-weight: 600; font-size: 12px; }
</style>
<div class="cc {{surface}}"><span class="tag">Booked</span><span class="title">Sat 14 June, 2:30 PM</span><span class="body">Ramp 2 · one boat · Ada Lovelace</span><span class="btn">Add to calendar</span></div>`
const SPACE = [{ value: 8, label: 'space-2' }, { value: 12, label: 'space-3' }, { value: 16, label: 'space-4' }, { value: 24, label: 'space-5' }, { value: 32, label: 'space-6' }]

const PICK = [
  { type: 'markdown', text: 'Three takes, each the real card at its own values:' },
  { type: 'choice', id: 'look', style: 'side', options: [
    { label: 'Quiet', value: 'quiet', description: 'Hairline, small title', preview: { type: 'preview', id: 'card', html: CARD, values: { pad: '12px', radius: '8px', size: '15px', surface: 'quiet' } } },
    { label: 'Roomy', value: 'roomy', description: 'More air, raised', preview: { type: 'preview', of: 'card', values: { pad: '20px', radius: '16px', size: '19px', surface: 'raised' } } },
    { label: 'Tinted', value: 'tinted', description: 'Accent wash, no frame', preview: { type: 'preview', of: 'card', values: { pad: '16px', radius: '12px', size: '16px', surface: 'tinted' } } },
  ] },
]
const DIAL = [
  { type: 'preview', html: CARD, values: { radius: '16px', size: '19px', surface: 'raised' } },
  { type: 'length', id: 'pad', label: 'Padding', stops: SPACE, default: 16 },
]

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Booked · Harbor</title>
<link rel="stylesheet" href="confirm.css">
<header><b>⚓ Harbor</b><span>Boat ramp bookings</span></header>
<main>
  <div class="card"><span class="tag">Booked</span><h1>Sat 14 June, 2:30 PM</h1><p>Ramp 2 · one boat · Ada Lovelace</p><a class="button" href="#">Add to calendar</a></div>
  <p class="note">We'll remind you the day before. Plans change? <a href="#">Cancel</a> up to an hour before.</p>
</main>
`
const STYLE = `:root { font: 16px/1.5 system-ui, sans-serif; color: #1d2733; background: #eef3f7; }
header { display: flex; justify-content: space-between; padding: 1.25rem 2rem; color: #51606f; }
header b { color: #1d2733; }
main { max-width: 26rem; margin: 3rem auto; padding: 0 1.5rem; }
.card { display: flex; flex-direction: column; gap: .5rem; padding: 32px; border-radius: 16px; background: white; box-shadow: 0 0 0 .5px #d0d7de, 0 12px 28px -12px rgb(29 39 51 / .35); }
.tag { align-self: flex-start; font-size: .75rem; font-weight: 600; color: #1f6feb; background: #e3edfd; padding: .1rem .6rem; border-radius: 999px; }
h1 { margin: 0; font-size: 1.6rem; letter-spacing: -.01em; }
.card p { margin: 0; color: #51606f; }
.button { align-self: flex-start; margin-top: .5rem; padding: .5rem 1.1rem; border-radius: 999px; background: #1f6feb; color: white; text-decoration: none; font-weight: 600; }
.note { color: #51606f; font-size: .9rem; text-align: center; margin-top: 1.5rem; }
.note a { color: #1f6feb; }
`

export const files = { harbor: { 'public/confirm.html': PAGE } }

export const turns = [
  turn(ASK, [call('ask_ui', { title: 'Which confirmation card?', blocks: PICK })]),
  turn(ASK, [text('Roomy it is. Now its padding, against the real card:'), call('ask_ui', { title: 'Dial in the padding', blocks: DIAL, submit: 'Use this' })]),
  turn(ASK, [start('Styling the confirmation page'), call('bash', { command: `cat > public/confirm.css <<'EOF'\n${STYLE}EOF` })]),
  turn(ASK, [call('pane_open', { kind: 'browser', params: { url: `http://localhost:${PORT}/confirm.html` } })]),
  turn(ASK, [finish('The roomy card, 32px of padding, on the confirmation page.')]),
  turn(ASK, [text('Roomy, with `--space-6` (32px) of padding: it\'s in `public/confirm.css`, and the page is beside this thread.')]),
]
