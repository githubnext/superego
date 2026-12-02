import {defineConfig} from 'vite'
import {rendererConfig} from '@githubnext/projections/vite'

// Diff first; side by side shows each revision's cost on its own. The strips are a picture of the parts, drawn as
// chips below them, so the renderer draws no relationships (the extraction has none).
export default defineConfig({
  ...rendererConfig({
    view: 'src/view.tsx',
    name: 'turn-cost',
    title: 'Turn cost',
    handles: [],
    comparisonModes: ['diff', 'side-by-side'],
    capabilities: {drawsRelationships: false, changesScope: true},
  }),
  esbuild: {jsx: 'automatic'},
})
