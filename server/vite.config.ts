import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }

// Encore Server is built into one file holding the core and every package it uses, except sharp, which has a
// program built for each kind of chip and is installed next to it in the Docker image.
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  ssr: { noExternal: true, external: ['sharp'], target: 'node' },
  build: {
    ssr: 'server/src/index.ts',
    outDir: 'server/dist',
    emptyOutDir: true,
    target: 'node24',
    rollupOptions: { output: { entryFileNames: 'index.mjs' } }
  }
})
