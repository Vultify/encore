// Songs worth looking up: no album or no cover, not already identified, and with their file in place. Shared by the
// interface's Identify songs banner and Encore Server's own lookups for new songs.
export const needsIdentifying = (
  tracks: { id: number; album: string | null; artworkId: string | null; identified: boolean }[],
  missing: ReadonlySet<number> = new Set()
): number[] => tracks.filter((track) => !track.identified && (!track.album || !track.artworkId) && !missing.has(track.id)).map((track) => track.id)
