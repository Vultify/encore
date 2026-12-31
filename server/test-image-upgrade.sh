#!/bin/sh
# Checks an Encore Server image can replace an older one on the same data folder, the way pulling a new image does:
# the password, signed-in devices, songs, likes, playlists and listening history all stay.
# Usage: server/test-image-upgrade.sh <old image> [new image]   Needs Docker, and uses port 4533.
set -eu

old="$1"
new="${2:-encore-server:test}"
work="$(mktemp -d)"
container="encore-upgrade-${work##*.}"
umask 022
mkdir "$work/music"
for song in One Two Three; do
  install -m 644 "$(dirname "$0")/../tests/fixtures/silence.flac" "$work/music/Band - $song.flac"
done

fail() { echo "FAILED: $1" >&2; docker logs "$container" >&2 || true; exit 1; }
clean_up() {
  docker rm -f "$container" > /dev/null 2>&1 || true
  docker run --rm -v "$work:/work" --entrypoint sh "$new" -c 'rm -rf /work/*' > /dev/null 2>&1 || true
  rmdir "$work" 2> /dev/null || true
}
trap clean_up EXIT

# Replaces the container with a new one from the image. Only the data and music folders carry over.
replace() {
  if docker inspect "$container" > /dev/null 2>&1; then
    docker stop "$container" > /dev/null
    docker rm "$container" > /dev/null
  fi
  docker run -d --name "$container" -p 127.0.0.1:4533:4533 -v "$work/music:/music:ro" -v "$work/data:/data" "$1" > /dev/null
  for _ in $(seq 1 30); do
    curl -sf http://127.0.0.1:4533/api/status > /dev/null && return 0
    sleep 1
  done
  fail "the server didn't answer"
}

# With no argument, sets the server up and prints what it holds. Given what an earlier call printed, checks it's all
# still there instead.
library() {
  docker exec -i --user 1000:1000 -e SAVED="${1:-}" "$container" node --input-type=module - <<'NODE'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const origin = `http://127.0.0.1:${process.env.PORT}`
const saved = process.env.SAVED ? JSON.parse(process.env.SAVED) : null
const headers = { 'Content-Type': 'application/json' }
const password = saved?.password ?? crypto.randomUUID()
const post = (path, body) => fetch(`${origin}/api/${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
const status = async () => (await fetch(`${origin}/api/status`, { headers })).json()
async function call(channel, ...args) {
  const response = await post(`call/${channel}`, { args })
  assert.equal(response.status, 200, channel)
  return (await response.json()).result
}

if (saved) headers.Cookie = saved.cookie
else {
  // Servers from before setup tokens don't write one.
  const setupToken = existsSync('/data/setup-token') ? readFileSync('/data/setup-token', 'utf8').trim() : undefined
  const setup = await post('setup', { password, setupToken })
  assert.equal(setup.status, 200, 'setup')
  headers.Cookie = setup.headers.get('set-cookie').split(';')[0]
}

const now = await status()
assert.equal(now.needsSetup, false)
assert.equal(now.signedIn, true, 'this device is still signed in')
for (let attempt = 0; (await status()).scan.scanning; attempt++) {
  assert.ok(attempt < 100, 'the first scan finished')
  await new Promise((resolve) => setTimeout(resolve, 100))
}

if (!saved) {
  const ids = (await call('library:get-tracks')).map((track) => track.id)
  assert.equal(ids.length, 3)
  await call('library:set-liked', [ids[1]], true)
  await call('playlists:create', 'Road trip', [ids[2], ids[0]])
  await call('library:update-listen', await call('library:start-listen', ids[0], null), 42, true)
}

const tracks = await call('library:get-tracks')
const song = await fetch(`${origin}/media/track/${tracks[0].id}`, { headers: { ...headers, Range: 'bytes=0-3' } })
assert.equal(song.status, 206)
assert.equal(await song.text(), 'fLaC')

const db = new DatabaseSync('/data/library.db', { readOnly: true })
const version = db.prepare('PRAGMA user_version').get().user_version
const held = {
  tracks: tracks.map(({ id, path, title, artist, likedAt, addedAt }) => ({ id, path, title, artist, likedAt, addedAt })),
  playlists: (await call('playlists:list')).map(({ id, name, entries }) => ({ id, name, songs: entries.map((entry) => entry.trackId) })),
  listens: db.prepare('SELECT track_id, played_at, listened_seconds, counted FROM plays ORDER BY id').all().map((row) => ({ ...row }))
}
assert.equal(held.tracks.filter((track) => track.likedAt).length, 1)
assert.equal(held.playlists[0].songs.length, 2)
assert.equal(held.listens[0].listened_seconds, 42)
assert.equal(held.listens[0].counted, 1)
assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
if (saved) {
  assert.deepEqual(held, saved.held)
  assert.ok(version >= saved.version, 'the library schema did not go backwards')
  // Replacing an image only creates a backup when the library schema advances.
  if (version > saved.version) {
    const path = `/data/backups/library-v${saved.version}-before-v${version}.db`
    assert.ok(existsSync(path), `missing migration backup: ${path}`)
    const copy = new DatabaseSync(path, { readOnly: true })
    assert.equal(copy.prepare('PRAGMA user_version').get().user_version, saved.version)
    const liked = copy.prepare('SELECT id FROM tracks WHERE liked_at IS NOT NULL').all().map((row) => row.id)
    assert.deepEqual(liked, held.tracks.filter((track) => track.likedAt).map((track) => track.id))
    copy.close()
  }
  assert.equal((await post('sign-in', { password })).status, 200, 'the password still works')
} else console.log(JSON.stringify({ password, cookie: headers.Cookie, held, version }))
NODE
}

echo "Set up the older image"
replace "$old"
saved="$(library)" || fail "the older image couldn't be set up"

echo "The new image keeps everything and backs up the library if the schema changes"
replace "$new"
library "$saved" || fail "something changed in the upgrade"

echo "So does replacing the container again"
replace "$new"
library "$saved" || fail "something changed after the second replacement"

echo "The upgrade check passed"
