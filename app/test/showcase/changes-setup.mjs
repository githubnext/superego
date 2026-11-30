// The `panes` scene's huge diff: a repository of 10,000 small files and a 20,000-line one, each file then changed
// (every line of the big one), uncommitted. And its long lines (`<long>`): a 2,000-line file of lines some 300
// characters long, each changed, to scroll through wrapped. `node changes-setup.mjs <dir> <long>`, before the app starts.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [repo, longRepo] = process.argv.slice(2)
const at = Date.now()
mkdirSync(join(repo, 'src'), { recursive: true })
const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { maxBuffer: 256 * 1024 * 1024 })
const write = (round) => {
  for (let i = 0; i < 10_000; i++) writeFileSync(join(repo, 'src', `icon-${String(i).padStart(5, '0')}.ts`), `export const icon${i} = '${'ab'[round]}${i}'\n`)
  writeFileSync(join(repo, 'src', 'huge.ts'), Array.from({ length: 20_000 }, (_, i) => `export const value${i} = ${round ? `'${i}'` : i}`).join('\n') + '\n')
}
git('init', '-q', '-b', 'main')
write(0)
git('add', '-A')
git('commit', '-qm', 'start')
write(1)
console.log(`changes-setup: 10,001 files changed in ${repo}, made in ${Date.now() - at} ms`)

// The long lines: words of differing lengths, so they wrap as prose does.
const WORDS = ['ledger', 'a', 'reconciles', 'each', 'statement', 'line', 'against', 'the', 'bank', 'export', 'by', 'date', 'amount', 'and', 'payee', 'then', 'marks', 'what', 'is', 'left', 'over']
mkdirSync(join(longRepo, 'src'), { recursive: true })
const longGit = (...args) => execFileSync('git', ['-C', longRepo, '-c', 'user.name=x', '-c', 'user.email=x@x', ...args])
const writeLong = (round) => writeFileSync(join(longRepo, 'src', 'notes.ts'), Array.from({ length: 2_000 }, (_, i) => {
  const words = Array.from({ length: 44 + (i % 17) }, (_, j) => WORDS[(i * 7 + j * (round ? 5 : 2)) % WORDS.length])
  return `export const note${i} = '${words.join(' ')}'`
}).join('\n') + '\n')
longGit('init', '-q', '-b', 'main')
writeLong(0)
longGit('add', '-A')
longGit('commit', '-qm', 'start')
writeLong(1)
console.log(`changes-setup: 2,000 long lines changed in ${longRepo}`)
