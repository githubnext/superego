// The example clip's own: a thread that hasn't started yet, and the answer its first message gets.
import { text, turn } from './turns.mjs'

export const ASK = 'What does greet() do?'

export const turns = [
  turn(ASK, [text('`greet(name)` says hello: `greet(\'you\')` gives back **Hello, you!** Its one test, in `test/greet.test.mjs`, checks just that.')]),
]
