// The changes of a large change, read in a moment: `pnpm test:perf`, not `pnpm test`. Listing 2,000 changed files is git
// reading each, which on a busy Mac (its file scanning looking at each) took a minute and more, near the limit of a test
// and holding up the whole suite. What's asserted is the daemon's: the 20,000-line file's patch and every other answer
// meanwhile, which take milliseconds even then. daemon.test.ts runs the same at a tenth of the scale.
import { it } from 'vitest'
import { listsHuge } from './huge.ts'

it('lists 2,000 changed files and reads a 20,000-line one in a moment, the daemon answering all along', { timeout: 180_000 }, () => listsHuge(2_000))
