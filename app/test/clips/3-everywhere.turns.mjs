// Clip 3's turns: the waitlist thread goes on, from the desktop and then from the phone: emailing the next in line
// when a place frees up, then committing it.
import { call, commit, finish, start, text, turn } from './turns.mjs'

/** The waitlist thread's first message: its turns are found by it. */
const WAITLIST = 'When a slot is full, let people join a waitlist'
export const FROM_DESKTOP = 'Also email the next in line when their place opens up.'
export const FROM_PHONE = 'Looks good. Commit it.'

const EMAIL = `import { offerNext } from './waitlist.mjs'

/** A place freed: the first in line offered it by email, with an hour to take it. */
export async function emailOffer(slot, send) {
  const offer = offerNext(slot)
  if (offer) await send(offer.name, \`A place opened up at \${slot.minutes / 60}:00. It's yours for an hour.\`)
  return offer
}
`

export const turns = [
  turn(WAITLIST, [start('Emailing the next in line'), call('bash', { command: `cat > src/offer-email.mjs <<'EOF'\n${EMAIL}EOF\nnpm test --silent 2>&1 | tail -2` })]),
  turn(WAITLIST, [finish('A freed place is offered by email to the first in line.')]),
  turn(WAITLIST, [text("Done: when a place frees up, the first in line gets an email offering it, good for an hour. It's in `src/offer-email.mjs`, and the tests pass.")]),
  turn(WAITLIST, [call('bash', { command: commit('Email the next in line when a place opens') })]),
  turn(WAITLIST, [text('Committed: **Email the next in line when a place opens**.')]),
]
