// Clip 3's turns: threads at work on this computer, and the one shown as workbox's (machines.mjs's `mirror`): a load
// test of Harbor's booking API, held until the clip lets it go (`node scripts/load.mjs`, its gate `load`), then its
// findings, streamed in. And the load test it runs.
import { call, finish, gated, start, text, turn } from './turns.mjs'

export const LOAD = { title: 'Load test the booking API', prompt: 'Load test the booking API with 200 users, and tell me what slows down first.' }
export const PAYMENTS = { title: 'Retry failed payments', prompt: 'Retry the payments that failed overnight, and tell me which still fail.' }
export const EMAILS = { title: 'Reminder emails', prompt: 'Send a reminder email the day before each booking.' }

export const files = {
  harbor: {
    'scripts/load.mjs': `// A load test of the booking API: users booking and cancelling slots at once.
import { gate } from './gate.mjs'

const users = Number(process.argv[process.argv.indexOf('--users') + 1]) || 50
console.log(\`\${users} users, 60s against staging…\`)
await gate('load')
console.log('route              p50     p95   errors')
console.log('GET  /slots        84ms   210ms   0')
console.log('POST /bookings    120ms   340ms   0')
console.log('POST /cancel       96ms   180ms   0')
`,
  },
}

export const turns = [
  turn(LOAD.prompt, [start('Load testing the booking API'), call('bash', { command: 'node scripts/load.mjs --users 200' })]),
  turn(LOAD.prompt, [finish('200 users for a minute: no errors, bookings the slowest.')]),
  turn(LOAD.prompt, [text(`200 users for a minute, no errors. **Booking** slows down first: its p95 is 340 ms, against 210 ms for the slot search.

| Route | p50 | p95 |
| --- | ---: | ---: |
| \`GET /slots\` | 84 ms | 210 ms |
| \`POST /bookings\` | 120 ms | 340 ms |

Each booking checks every slot of the day for a clash. An index on \`(day, minutes)\` should bring it under 150 ms.`)]),
  turn(PAYMENTS.prompt, [start('Retrying the failed payments'), call('bash', { command: gated('payments') })]),
  turn(EMAILS.prompt, [start('Writing the reminder email'), call('bash', { command: gated('emails') })]),
]
