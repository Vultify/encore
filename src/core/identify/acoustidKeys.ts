// Where AcoustID answers, and Encore's own application key, which every request carries. AcoustID expects an
// application to ship its key, so this isn't a secret: what's private is each person's own key, from connecting.
// Tests point both at a stand-in so they never depend on AcoustID.
export const ACOUSTID_LOOKUP_URL = process.env.ENCORE_ACOUSTID_URL ?? 'https://api.acoustid.org/v2/lookup'
export const ACOUSTID_API = new URL('.', ACOUSTID_LOOKUP_URL).toString()
export const APP_KEY = process.env.ENCORE_ACOUSTID_APP_KEY ?? 'REPLACE_WITH_ENCORE_APP_KEY'
