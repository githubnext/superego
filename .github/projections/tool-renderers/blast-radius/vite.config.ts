import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections/vite'

// Diff first; side by side shows each revision's board on its own. Tools are placed, not linked: no relationships.
export default defineConfig({
  ...rendererConfig({
    view: 'src/view.tsx',
    name: 'blast-radius',
    title: 'Blast radius',
    handles: [],
    comparisonModes: ['diff', 'side-by-side'],
    capabilities: {drawsRelationships: false, changesScope: true},
  }),
  esbuild: {jsx: 'automatic'},
})
