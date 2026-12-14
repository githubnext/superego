import { defineConfig } from 'electron-vite'
import { superegoConfig } from '@superegotools/app/vite'

export default defineConfig(({ command, mode }) => {
  // Only dev and the local test builder opt in. Package and release use plain `build`,
  // even from a shell with the flag set. Fold the branches before bundling either half.
  const experiments = (command === 'serve' || mode === 'experiments') && process.env.SUPEREGO_EXPERIMENTS === '1'
  const config = superegoConfig(import.meta.dirname)
  for (const target of [config.main!, config.renderer!]) {
    target.define = { ...target.define, 'process.env.SUPEREGO_EXPERIMENTS': JSON.stringify(experiments ? '1' : '') }
  }
  return config
})
