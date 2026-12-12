import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchEncore } from './launch'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  const encore = await launchEncore()
  app = encore.app
  page = encore.page
})

test.afterEach(async () => {
  await app.close()
})

const isVisible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())

test('opens the Stage layout, switches views from the nav pill, and closes to the tray', async () => {
  await expect(page).toHaveTitle('Encore')
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(nav).toBeVisible()
  await expect(page.getByRole('region', { name: 'Now playing' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Library' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Player' })).toBeVisible()
  await expect(page.getByText('Your library is empty')).toBeVisible()
  // The window only appears once its first frame is painted, which can come a moment after the page is ready, and a
  // hidden window can't be captured.
  await expect.poll(isVisible).toBe(true)
  await page.screenshot({ path: 'test-results/stage-library.png' })

  await nav.getByRole('button', { name: 'Home' }).click()
  await expect(page.getByRole('region', { name: 'Home' })).toBeVisible()
  await nav.getByRole('button', { name: 'Search' }).click()
  await expect(page.getByRole('searchbox')).toBeFocused()
  await nav.getByRole('button', { name: 'Library' }).click()
  await expect(page.getByRole('region', { name: 'Library' })).toBeVisible()

  await expect.poll(isVisible).toBe(true)
  await page.getByRole('button', { name: 'Close to tray' }).click()
  await expect.poll(isVisible).toBe(false)
})
