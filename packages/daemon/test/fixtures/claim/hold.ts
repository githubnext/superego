// A bare process holding a data folder's claim until it's killed.
import { claimDataDir } from '../../../src/claim.ts'

if (!('claim' in await claimDataDir(process.argv[2]!, 'held'))) throw new Error('claimed already')
console.log('held')
setInterval(() => {}, 1000)
