// Windows paths ignore case, so two spellings of a path name the same file and lookups use a lowercased copy.
// Linux paths keep their case: Song.mp3 and song.mp3 are two different files.
const IGNORES_CASE = process.platform === 'win32'

export const locationKey = (path: string): string => (IGNORES_CASE ? path.toLowerCase() : path)
