// Progress and results the core sends while it works, like scan progress and identify results, passed on to every
// signed-in browser that's listening. One person uses the server, so everyone listening sees the same events.

export type Listener = (channel: string, payload: unknown) => void

export function createEvents() {
  const listeners = new Set<Listener>()
  return {
    listen(listener: Listener): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    send(channel: string, payload: unknown): void {
      for (const listener of listeners) listener(channel, payload)
    }
  }
}

export type Events = ReturnType<typeof createEvents>
