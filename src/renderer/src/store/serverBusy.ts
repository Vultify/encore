import { SERVER_BUSY } from '@shared/api'
import { notify } from './notice'

// Electron adds the IPC channel to errors and drops the HTTP status.
export function serverBusy(error: unknown): boolean {
  return error instanceof Error && error.message.endsWith(SERVER_BUSY)
}

// Retry reads only. A write may have gone through even if its reply was lost.
export async function readWhenAvailable<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read()
    } catch (error) {
      if (!serverBusy(error)) throw error
      if (attempt === 2) {
        notify(SERVER_BUSY, { persist: true, action: { label: 'Reload', run: () => location.reload() } })
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
}
