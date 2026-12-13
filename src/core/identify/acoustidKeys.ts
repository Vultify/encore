// Where AcoustID answers, and Encore's own application key, which every request carries. AcoustID expects an
// application to ship its key, so this isn't a secret: what's private is each person's own key, from connecting.
// Tests point both at a stand-in so they never depend on AcoustID.
const DEFAULT_LOOKUP_URL = 'https://api.acoustid.org/v2/lookup'

// A broken address falls back to AcoustID's own rather than stopping Encore from starting.
function lookupUrl(): string {
  try {
    return new URL(process.env.ENCORE_ACOUSTID_URL ?? DEFAULT_LOOKUP_URL).toString()
  } catch {
    return DEFAULT_LOOKUP_URL
  }
}

export const ACOUSTID_LOOKUP_URL = lookupUrl()
export const ACOUSTID_API = new URL('.', ACOUSTID_LOOKUP_URL).toString()
export const APP_KEY = process.env.ENCORE_ACOUSTID_APP_KEY ?? 'RhZAG7aoDc'

// AcoustID allows three requests a second, so every request to it, lookups and connecting alike, waits its turn.
const REQUEST_GAP_MS = 400
let lastRequest = 0

export async function waitTurn(): Promise<void> {
  const wait = lastRequest + REQUEST_GAP_MS - Date.now()
  lastRequest = Math.max(Date.now(), lastRequest + REQUEST_GAP_MS)
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
}
