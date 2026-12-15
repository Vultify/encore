// Turns what was typed into the server's address: http:// is assumed, and only the scheme, name and port are kept,
// since the server answers at its root. Null when it isn't an address at all.
export function serverAddress(typed: string): string | null {
  const text = typed.trim()
  if (!text) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}
