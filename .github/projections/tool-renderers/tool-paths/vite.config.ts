import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections/vite'

// Diff first; side by side shows each revision's paths on their own. A tool's teachers are its relationships, drawn
// as chips in its first lane.
export default defineConfig({
  ...rendererConfig({
    view: 'src/view.tsx',
    name: 'tool-paths',
    title: 'Tool paths',
    handles: [],
    comparisonModes: ['diff', 'side-by-side'],
    capabilities: {changesScope: true},
  }),
  esbuild: {jsx: 'automatic'},
})
