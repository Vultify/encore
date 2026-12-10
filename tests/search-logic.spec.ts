import { expect, test } from '@playwright/test'
import type { Track } from '../src/shared/api'
import { normalize } from '../src/shared/text'
import { searchLibrary } from '../src/renderer/src/lib/search'

let nextId = 1
const song = (title: string, artist: string | null = null, album: string | null = null): Track => ({
  id: nextId++,
  path: `C:\\Music\\${title}.mp3`,
  format: 'mp3',
  title,
  artist,
  album,
  albumArtist: null,
  trackNumber: null,
  discNumber: null,
  year: null,
  duration: 200,
  artworkId: null,
  addedAt: 0,
  likedAt: null,
  identified: false
})

const library = (tracks: Track[]) => ({ tracks, artists: [], albums: [], playlists: [] })
const titles = (query: string, tracks: Track[]): string[] => searchLibrary(query, library(tracks)).songs.map((track) => track.title)

test('every word has to match the start of a word, in any field, ignoring case, accents, and punctuation', () => {
  expect(normalize("  Beyoncé's  HALO! ")).toBe('beyonce s halo')
  expect(normalize('AC/DC')).toBe('ac dc')

  const tracks = [song('In the End', 'Linkin Park'), song('Parkway Drive', 'Someone'), song('Blinking', 'Park Band')]
  expect(titles('lin park', tracks)).toEqual(['In the End'])
  expect(titles('ink', tracks)).toEqual([])
  expect(titles('numb linkin', [song('Numb', 'Linkin Park'), song('Numb', 'U2')])).toEqual(['Numb'])

  // An empty or blank search finds nothing.
  expect(titles('', tracks)).toEqual([])
  expect(titles('   !!  ', tracks)).toEqual([])
})

test('exact matches rank first, then whole-word and partial starts, and titles beat artists, which beat albums', () => {
  const numbs = [song('Numbers', 'Band'), song('Numb (Live)', 'Linkin Park'), song('Numb', 'Linkin Park'), song('Comfortably Numb', 'Pink Floyd')]
  expect(titles('numb', numbs)).toEqual(['Numb', 'Numb (Live)', 'Numbers', 'Comfortably Numb'])
  expect(titles('halo', [song('Other', 'Band', 'Halo'), song('Song', 'Halo'), song('Halo', 'Beyonce')])).toEqual(['Halo', 'Song', 'Other'])
})
