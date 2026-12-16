/// <reference lib="dom" />
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

test('Unraid offers the same safe defaults exercised by the image checks', async ({ page }) => {
  const template = 'templates/encore-server.xml'
  const xml = (path: string) => readFileSync(path, 'utf8')
  const result = await page.evaluate(([app, profile]) => {
    const parse = (text: string) => {
      const doc = new DOMParser().parseFromString(text, 'application/xml')
      // Chromium can preserve every field before an XML error, even with a missing closing tag.
      const error = doc.querySelector('parsererror')
      if (error) throw new Error(error.textContent)
      return doc
    }
    const root = parse(app)
    const fields = Array.from(root.querySelectorAll('Config'), (field) => ({
      type: field.getAttribute('Type'),
      target: field.getAttribute('Target'),
      mode: field.getAttribute('Mode'),
      required: field.getAttribute('Required'),
      initial: field.textContent,
      fallback: field.getAttribute('Default')
    }))
    return {
      profile: parse(profile).querySelector('CommunityApplications > Profile')?.textContent.trim(),
      version: root.querySelector('Container')?.getAttribute('version'),
      repository: root.querySelector('Repository')?.textContent,
      url: root.querySelector('TemplateURL')?.textContent,
      web: root.querySelector('WebUI')?.textContent,
      network: root.querySelector('Network')?.textContent,
      privileged: root.querySelector('Privileged')?.textContent,
      fields
    }
  }, [xml(template), xml('ca_profile.xml')])

  expect(result.profile).toBeTruthy()
  expect(result.version).toBe('2')
  expect(result.repository).toBe('ghcr.io/vultify/encore-server:latest')
  expect(result.url).toBe(`https://raw.githubusercontent.com/Vultify/encore/main/${template}`)
  expect(result.web).toBe('http://[IP]:[PORT:4533]/')
  expect(result.network).toBe('bridge')
  expect(result.privileged).toBe('false')
  const config = (type: string, target: string, mode: string, value: string) =>
    ({ type, target, mode, required: 'true', initial: value, fallback: value })
  expect(result.fields).toHaveLength(6)
  expect(result.fields).toEqual(expect.arrayContaining([
    config('Port', '4533', 'tcp', '4533'),
    config('Path', '/music', 'ro', ''),
    config('Path', '/data', 'rw', '/mnt/user/appdata/encore-server'),
    config('Variable', 'PUID', '', '99'),
    config('Variable', 'PGID', '', '100'),
    config('Variable', 'ENCORE_SCAN_MINUTES', '', '60')
  ]))
})
