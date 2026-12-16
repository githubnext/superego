// Check every chunk (including lazy imports), not just which extensions are switched on.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

for (const dir of ['out/main', 'out/renderer']) {
  const required = ['artifacts.list', ...(dir === 'out/main'
    ? ['schedules-page', 'publish_artifact', 'Publish the same path again']
    : ['schedules-page__list', 'Artifacts '])]
  const found = new Set()
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!/\.(js|css)$/.test(file)) continue
    const code = readFileSync(join(dir, file), 'utf8')
    for (const marker of required) if (code.includes(marker)) found.add(marker)
  }
  for (const marker of required) if (!found.has(marker)) throw new Error(`${dir}: missing ${marker}`)
}
