import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  timeout: 30_000,
  outputDir: 'test-results',
  reporter: 'list',
  workers: 1,
  // The web app tests run in Chromium. CHROMIUM_PATH points them at a Chromium already installed, instead of the one
  // `npx playwright install chromium` downloads.
  use: { launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined } }
})
