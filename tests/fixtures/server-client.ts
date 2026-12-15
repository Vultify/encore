import { expect } from '@playwright/test'

// A browser holding one signed-in cookie.
export function browser(url: string) {
  let cookie = ''
  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(`${url}${path}`, { ...init, headers: { ...(init.headers as object), ...(cookie && { Cookie: cookie }) } })
    const set = response.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0]
    return response
  }
  const post = (path: string, body: unknown): Promise<Response> =>
    send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return {
    send,
    post,
    status: async () => (await send('/api/status')).json(),
    call: async <T>(channel: string, ...args: unknown[]): Promise<T> => {
      const response = await post(`/api/call/${channel}`, { args })
      expect(response.status, channel).toBe(200)
      return ((await response.json()) as { result: T }).result
    },
    setCookieHeader: () => cookie
  }
}

export async function waitForScan(client: ReturnType<typeof browser>): Promise<void> {
  await expect.poll(async () => (await client.status()).scan.scanning, { timeout: 10_000 }).toBe(false)
}
