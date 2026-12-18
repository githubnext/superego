// The @superegotools/ui playground: every component, live, in the window's tokens and themes, and the token tuner
// (tuner.html). `pnpm ui:playground` serves it (on every interface, so a phone on the tailnet can open it too; PORT to
// choose the port); `pnpm ui:playground:build` writes it to playground/dist, a static page to screenshot.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const page = (name: string) => new URL(name, import.meta.url).pathname

export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.PORT) || 5190 },
  // One page each, all of it at once: no need to split them.
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000, rollupOptions: { input: { index: page('index.html'), tuner: page('tuner.html') } } },
})
