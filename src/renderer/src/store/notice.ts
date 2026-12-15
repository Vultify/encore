import { useSyncExternalStore } from 'react'
import type { ScanIssue } from '@shared/api'
import { onServer } from '@/host'

export interface NoticeAction {
  label: string
  run: () => void
}

export interface Notice {
  text: string
  // Keeps it up until replaced or cleared, for work still in progress.
  persist: boolean
  action?: NoticeAction
}

// The one short message shown in the toast above the dock. Anything in the app can post one.
let notice: Notice | null = null
const listeners = new Set<() => void>()

const emit = (): void => listeners.forEach((listener) => listener())

export function notify(text: string, options: { persist?: boolean; action?: NoticeAction } = {}): void {
  notice = { text, persist: options.persist ?? false, action: options.action }
  emit()
}

const scanMessages = {
  permission: onServer
    ? 'Music access denied. Check read permissions and the Docker PUID and PGID, then scan again.'
    : 'Music access denied. Check read permissions for your files and folders, then try again.',
  unavailable: 'Some music is unavailable. Check the folder, drive or network share, then scan again.',
  changed: 'A song changed during the scan. Scan again when the download or copy finishes.'
}

export function notifyScanIssue(issue?: ScanIssue): void {
  if (!issue) {
    if (notice && Object.values(scanMessages).includes(notice.text)) clearNotice()
    return
  }
  notify(scanMessages[issue], { persist: true, action: { label: 'Got it', run: () => {} } })
}

// With some words given, clears the notice only while it still says them, so a newer one stays.
export function clearNotice(text?: string): void {
  if (text !== undefined && notice?.text !== text) return
  notice = null
  emit()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useNotice = (): Notice | null => useSyncExternalStore(subscribe, () => notice)
