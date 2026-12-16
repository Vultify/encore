#!/bin/sh
# Checks a built Encore Server image starts and can write its data folder however that folder was made.
# Usage: server/test-image.sh [image]   (default encore-server:test). Needs Docker, and uses port 4533.
set -eu

image="${1:-encore-server:test}"
work="$(mktemp -d)"
container="encore-test-${work##*.}"
# The test users must be able to read the public fixtures regardless of the host umask.
umask 022
mkdir "$work/music"
fixture="$(dirname "$0")/../tests/fixtures/silence.flac"
install -m 644 "$fixture" "$work/music/song.flac"

stop() { docker rm -f "$container" > /dev/null 2>&1 || true; }
fail() { echo "FAILED: $1" >&2; docker logs "$container" >&2 || true; exit 1; }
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
  docker run -d --name "$container" -p 127.0.0.1:4533:4533 -v "$work/music:/music:ro" -v "$data:/data" "$@" "$image" > /dev/null
  wait_ready
}

wait_ready() {
  for _ in $(seq 1 30); do
    curl -sf http://127.0.0.1:4533/api/status > /dev/null && return 0
    sleep 1
  done
  fail "the server didn't answer"
}

# Checks the server runs as the user, and owns the library it made in the data folder.
expect_owner() {
  ids="$(docker exec "$container" sh -c "awk '/^Uid/{u=\$2} /^Gid/{g=\$2} END{print u\":\"g}' /proc/1/status")"
  [ "$ids" = "$1" ] || fail "the server runs as $ids, not $1"
  owner="$(docker exec "$container" stat -c %u:%g /data/library.db)"
  [ "$owner" = "$1" ] || fail "library.db belongs to $owner, not $1"
}

echo "A data folder Docker makes, which belongs to root, with the default user"
start "$work/made-by-docker"
curl -sf http://127.0.0.1:4533/ | grep -q '<div id="root">' || fail "the web app isn't served"
docker exec "$container" fpcalc -version > /dev/null || fail "fpcalc is missing"
expect_owner 1000:1000

# Reuse the same sign-in after restarting the container with a newly available mount.
password="$(docker run --rm --entrypoint node "$image" -p 'crypto.randomUUID()')"
check_music() {
  docker exec -i --user "$1" -e TEST_PASSWORD="$password" "$container" node --input-type=module - "$2" <<'NODE'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const api = `http://127.0.0.1:${process.env.PORT}/api`
const headers = { 'Content-Type': 'application/json' }
const scenario = process.argv[2]
const { needsSetup } = await (await fetch(`${api}/status`)).json()
assert.equal(needsSetup, scenario !== 'afterRestart')
const credentials = { password: process.env.TEST_PASSWORD }
if (needsSetup) credentials.setupToken = readFileSync('/data/setup-token', 'utf8').trim()
const login = await fetch(`${api}/${needsSetup ? 'setup' : 'sign-in'}`, {
  method: 'POST', headers, body: JSON.stringify(credentials)
})
assert.equal(login.status, 200)
headers.Cookie = login.headers.get('set-cookie').split(';')[0]
async function call(channel, ...args) {
  const response = await fetch(`${api}/call/library:${channel}`, { method: 'POST', headers, body: JSON.stringify({ args }) })
  assert.equal(response.status, 200)
  return (await response.json()).result
}

// A manual scan after restart would hide a broken startup scan.
async function startupScan() {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { scan } = await (await fetch(`${api}/status`, { headers })).json()
    if (!scan.scanning) return scan
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.fail('Startup scan did not finish')
}
const scan = scenario === 'afterRestart' ? await startupScan() : await call('scan-folders')
const tracks = await call('get-tracks')
const folders = {
  readonly: [''],
  wrongUser: ['', 'group/'],
  wrongGroup: ['', 'owner/'],
  beforeRestart: ['', 'group/', 'owner/'],
  afterRestart: ['', 'group/', 'late/', 'owner/']
}[scenario]
assert.equal(scan.issue, scenario.startsWith('wrong') ? 'permission' : undefined)
assert.deepEqual(tracks.map(t => t.path).sort(), folders.map(folder => `/music/${folder}song.flac`).sort())
for (const track of tracks) {
  const response = await fetch(`http://127.0.0.1:${process.env.PORT}/media/track/${track.id}`, {
    headers: { Cookie: headers.Cookie, Range: 'bytes=0-3' }
  })
  assert.equal(response.status, 206)
  assert.equal(await response.text(), 'fLaC')
}
if (scenario === 'readonly') {
  const [{ id }] = tracks
  // Seed a match without depending on a public lookup service.
  const db = new DatabaseSync(`${process.env.ENCORE_DATA_DIR}/library.db`)
  db.prepare("INSERT INTO track_matches (track_id, source, source_id, title, matched_at) VALUES (?, 'test', '1', 'Matched', 1)").run(id)
  db.close()
  assert.deepEqual(await call('save-to-files', [id]), {
    saved: [],
    failed: [{ trackId: id, title: 'Matched', reason: 'The music folder is mounted read-only.' }]
  })
  assert.equal((await call('get-tracks'))[0].identified, true)
}
NODE
}

echo "Saving tags on a read-only music mount reports the problem and keeps the match"
check_music 1000:1000 readonly
cmp "$fixture" "$work/music/song.flac" || fail "the read-only file changed"

echo "Back up online and restore offline through the image start script"
snapshot="$(timeout 30 docker run --rm -v "$work/made-by-docker:/data" "$image" encore-start backup)"
docker stop "$container" > /dev/null
timeout 30 docker run --rm --user 1000:1000 -v "$work/made-by-docker:/data" "$image" encore-start restore "$snapshot" --confirm

echo "The same on Unraid, as nobody:users (99:100)"
start "$work/unraid" -e PUID=99 -e PGID=100 -e ENCORE_SCAN_MINUTES=60
expect_owner 99:100
check_music 99:100 readonly

echo "Restarted as a different user, which takes over the existing library"
start "$work/unraid" -e PUID=1001 -e PGID=1001
expect_owner 1001:1001

echo "Run with --user, which works as before when the folder is already that user's"
mkdir "$work/own-folder"
docker run --rm -v "$work/own-folder:/data" --entrypoint chown "$image" 1000:1000 /data
start "$work/own-folder" --user 1000:1000
expect_owner 1000:1000

echo "A wrong user or group leaves the other music shares playable"
for share in owner group late; do
  mkdir "$work/music/$share" "$work/$share"
done
install -m 644 "$fixture" "$work/owner/song.flac"
install -m 644 "$fixture" "$work/group/song.flac"
docker run --rm -v "$work:/work" --entrypoint sh "$image" -ec '
  chown 1100:0 /work/owner
  chmod 700 /work/owner
  chown 0:1200 /work/group
  chmod 750 /work/group
'
start_shares() {
  start "$work/$1" -e PUID="$2" -e PGID="$3" \
    -v "$work/owner:/music/owner:ro" -v "$work/group:/music/group:ro" -v "$work/late:/music/late:ro"
}
start_shares wrong-user 1101 1200
check_music 1101:1200 wrongUser
start_shares wrong-group 1100 1201
check_music 1100:1201 wrongGroup

echo "Restarting picks up a share mounted after the container started"
start_shares correct 1100 1200
# Replacing the directory leaves Docker bound to the old one, like a late host mount.
mv "$work/late" "$work/empty"
mkdir "$work/late"
install -m 644 "$fixture" "$work/late/song.flac"
check_music 1100:1200 beforeRestart
docker restart "$container" > /dev/null
wait_ready
check_music 1100:1200 afterRestart

echo "A PUID that isn't a number stops it with a message"
stop
# A time limit, so if it ever starts anyway the check fails instead of waiting forever.
status=0
timeout 30 docker run --rm --name "$container" -e PUID=nobody -v "$work/bad:/data" "$image" > "$work/bad.log" 2>&1 || status=$?
[ "$status" != 0 ] || fail "it started with PUID=nobody"
[ "$status" != 124 ] || fail "it kept running with PUID=nobody"
grep -q 'PUID and PGID must be numbers' "$work/bad.log" || fail "no message about PUID: $(cat "$work/bad.log")"

echo "All image checks passed"
