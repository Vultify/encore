#!/bin/sh
# Checks a built Encore Server image starts and can write its data folder however that folder was made.
# Usage: server/test-image.sh [image]   (default encore-server:test). Needs Docker, and uses port 4533.
set -eu

image="${1:-encore-server:test}"
work="$(mktemp -d)"
mkdir "$work/music"
fixture="$(dirname "$0")/../tests/fixtures/silence.flac"
cp "$fixture" "$work/music/song.flac"

stop() { docker rm -f encore-test > /dev/null 2>&1 || true; }
fail() { echo "FAILED: $1" >&2; docker logs encore-test >&2 || true; exit 1; }
# The folders end up belonging to other users, so they're removed from inside a container, pass or fail.
clean_up() {
  stop
  docker run --rm -v "$work:/work" --entrypoint sh "$image" -c 'rm -rf /work/*' > /dev/null 2>&1 || true
  rmdir "$work" 2> /dev/null || true
}
trap clean_up EXIT

# Runs the image with the given data folder and extra options, and waits for it to answer.
start() {
  data="$1"
  shift
  stop
  docker run -d --name encore-test -p 4533:4533 -v "$work/music:/music:ro" -v "$data:/data" "$@" "$image" > /dev/null
  for _ in $(seq 1 30); do
    curl -sf http://localhost:4533/api/status > /dev/null && return 0
    sleep 1
  done
  fail "the server didn't answer"
}

# Checks the server runs as the user, and owns the library it made in the data folder.
expect_owner() {
  ids="$(docker exec encore-test sh -c "awk '/^Uid/{u=\$2} /^Gid/{g=\$2} END{print u\":\"g}' /proc/1/status")"
  [ "$ids" = "$1" ] || fail "the server runs as $ids, not $1"
  owner="$(docker exec encore-test stat -c %u:%g /data/library.db)"
  [ "$owner" = "$1" ] || fail "library.db belongs to $owner, not $1"
}

echo "A data folder Docker makes, which belongs to root, with the default user"
start "$work/made-by-docker"
curl -sf http://localhost:4533/ | grep -q '<div id="root">' || fail "the web app isn't served"
docker exec encore-test fpcalc -version > /dev/null || fail "fpcalc is missing"
expect_owner 1000:1000

echo "Saving tags on a read-only music mount reports the problem and keeps the match"
docker exec -i --user 1000:1000 encore-test node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const api = `http://127.0.0.1:${process.env.PORT}/api`
const headers = { 'Content-Type': 'application/json' }
const setupToken = readFileSync('/data/setup-token', 'utf8').trim()
const setup = await fetch(`${api}/setup`, { method: 'POST', headers, body: JSON.stringify({ setupToken, password: crypto.randomUUID() }) })
assert.equal(setup.status, 200)
headers.Cookie = setup.headers.get('set-cookie').split(';')[0]
async function call(channel, ...args) {
  const response = await fetch(`${api}/call/library:${channel}`, { method: 'POST', headers, body: JSON.stringify({ args }) })
  assert.equal(response.status, 200)
  return (await response.json()).result
}

await call('scan-folders')
const [{ id }] = await call('get-tracks')
// Seed a match without depending on a public lookup service.
const db = new DatabaseSync(`${process.env.ENCORE_DATA_DIR}/library.db`)
db.prepare("INSERT INTO track_matches (track_id, source, source_id, title, matched_at) VALUES (?, 'test', '1', 'Matched', 1)").run(id)
db.close()
assert.deepEqual(await call('save-to-files', [id]), {
  saved: [],
  failed: [{ trackId: id, title: 'Matched', reason: 'The music folder is mounted read-only.' }]
})
assert.equal((await call('get-tracks'))[0].identified, true)
NODE
cmp "$fixture" "$work/music/song.flac" || fail "the read-only file changed"

echo "Back up online and restore offline through the image start script"
snapshot="$(timeout 30 docker run --rm -v "$work/made-by-docker:/data" "$image" encore-start backup)"
docker stop encore-test > /dev/null
timeout 30 docker run --rm --user 1000:1000 -v "$work/made-by-docker:/data" "$image" encore-start restore "$snapshot" --confirm

echo "The same on Unraid, as nobody:users (99:100)"
start "$work/unraid" -e PUID=99 -e PGID=100
expect_owner 99:100

echo "Restarted as a different user, which takes over the existing library"
start "$work/unraid" -e PUID=1001 -e PGID=1001
expect_owner 1001:1001

echo "Run with --user, which works as before when the folder is already that user's"
mkdir "$work/own-folder"
docker run --rm -v "$work/own-folder:/data" --entrypoint chown "$image" 1000:1000 /data
start "$work/own-folder" --user 1000:1000
expect_owner 1000:1000

echo "A PUID that isn't a number stops it with a message"
stop
# A time limit, so if it ever starts anyway the check fails instead of waiting forever.
status=0
timeout 30 docker run --rm --name encore-test -e PUID=nobody -v "$work/bad:/data" "$image" > "$work/bad.log" 2>&1 || status=$?
[ "$status" != 0 ] || fail "it started with PUID=nobody"
[ "$status" != 124 ] || fail "it kept running with PUID=nobody"
grep -q 'PUID and PGID must be numbers' "$work/bad.log" || fail "no message about PUID: $(cat "$work/bad.log")"

echo "All image checks passed"
