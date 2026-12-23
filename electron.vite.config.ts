import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const alias = { '@shared': resolve(__dirname, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias },
    build: { minify: true, rollupOptions: { input: {
      index: resolve(__dirname, 'src/main/index.ts'),
      'monitor-worker': resolve(__dirname, 'src/main/agents/monitor-worker.ts')
    } } }
  },
  // A sandboxed preload has to be CommonJS.
  preload: { resolve: { alias }, build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } } },
  renderer: {
    resolve: { alias },
    plugins: [react(), tailwindcss()],
    build: { minify: true, rollupOptions: { input: { overlay: resolve(__dirname, 'src/renderer/overlay.html'), settings: resolve(__dirname, 'src/renderer/settings.html') } } }
  }
})
