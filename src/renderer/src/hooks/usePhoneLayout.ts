import { useSyncExternalStore } from 'react'

// The width the stylesheets switch to the phone layout at (see tokens.css).
const phone = window.matchMedia('(max-width: 720px)')

function subscribe(listener: () => void): () => void {
  phone.addEventListener('change', listener)
  return () => phone.removeEventListener('change', listener)
}

// Whether the screen is narrow enough for the phone layout, following the phone as it turns.
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribe, () => phone.matches)
}
