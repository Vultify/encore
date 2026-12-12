import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }

// Encore Server's web app: the desktop app's interface from src/renderer, built for a browser into server/dist/web,
// where the server serves it. Built after the server itself, which empties server/dist first.
export default defineConfig({
  root: resolve('src/renderer'),
  base: '/',
  resolve: {
    alias: {
      '@': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  // The icons and manifest a phone reads when the web app is added to its home screen, copied as they are.
  publicDir: resolve('src/renderer/web-public'),
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  build: {
    outDir: resolve('server/dist/web'),
    emptyOutDir: true,
    target: 'es2023',
    rollupOptions: { input: resolve('src/renderer/web.html') }
  }
})
