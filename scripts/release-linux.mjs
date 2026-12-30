// Adds the Linux AppImage to the draft release alongside the locally built Windows installer.
// Run it from the commit the version tag points at, after pushing the tag.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const tag = `v${version}`
const FILES = ['dist/Encore-x86_64.AppImage', 'dist/latest-linux.yml']

function stop(message) {
  console.error(`Stopped: ${message}`)
  process.exit(1)
}

const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' })

// Runs a command and returns what it printed. Any failure stops the release, so a broken check never passes.
function read(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) stop(`${command} ${args.join(' ')} failed.\n${result.stderr ?? result.error?.message ?? ''}`)
  return result.stdout.trim()
}

// Whether the release for this tag is a draft: true, false, or null when there isn't one yet. Any other gh error,
// like being offline or signed out, stops the release instead of being taken as "no release".
function draftState() {
  const result = spawnSync('gh', ['release', 'view', tag, '--json', 'isDraft', '--jq', '.isDraft'], { encoding: 'utf8' })
  if (result.status === 0) return result.stdout.trim() === 'true'
  if (result.stderr?.includes('release not found')) return null
  stop(`couldn't ask GitHub about ${tag}.\n${result.stderr ?? result.error?.message ?? ''}`)
}

if (process.platform !== 'linux') stop('the AppImage can only be built on Linux.')
read('gh', ['auth', 'status'])
if (read('git', ['status', '--porcelain'])) stop('there are uncommitted changes. Commit them first, so the AppImage matches the release.')

// Build both packages from the same tagged commit.
const head = read('git', ['rev-parse', 'HEAD'])
const remoteTag = read('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`])
// An annotated tag lists its own id and then, ending in ^{}, the commit it points at. A plain tag lists the commit.
const lines = remoteTag.split('\n').filter(Boolean)
const remoteCommit = (lines.find((line) => line.endsWith('^{}')) ?? lines[0])?.split(/\s+/)[0]
if (!remoteCommit) stop(`${tag} isn't on GitHub yet. Tag the version bump with: git tag ${tag} && git push origin ${tag}`)
if (remoteCommit !== head) stop(`this isn't the commit ${tag} points at on GitHub. Check it out with: git fetch --tags && git checkout ${tag}`)

// A release people can already download is never changed by this script.
if (draftState() === false) stop(`${tag} is already published.`)

// Install locked dependencies and check the packaged AppImage before uploading.
run('npm', ['ci'])
run('npm', ['run', 'test:packaged:linux'])

// Check again in case someone published the draft during the build.
const draft = draftState()
if (draft === false) stop(`${tag} was published while the AppImage was building.`)
if (draft === null) {
  run('gh', ['release', 'create', tag, '--draft', '--verify-tag', '--title', `Encore ${version}`, '--notes', 'Release notes to come.'])
}
// A beta like v1.2.0-beta.1 is marked as a pre-release, so it isn't offered to everyone or linked as the latest.
if (version.includes('-')) run('gh', ['release', 'edit', tag, '--prerelease'])
run('gh', ['release', 'upload', tag, ...FILES, '--clobber'])
console.log(`\nAdded the AppImage to the ${tag} draft. Publish it on GitHub once the Windows installer is there too.`)
