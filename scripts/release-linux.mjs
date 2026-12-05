// Adds the Linux AppImage to the draft release for this version. GitHub builds the Windows installer into the same
// draft when the version tag is pushed (see .github/workflows/release.yml), so a release never needs Windows.
// Run it from the commit the version tag points at, after pushing the tag.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const tag = `v${version}`
const FILES = ['dist/Encore-x86_64.AppImage', 'dist/latest-linux.yml']

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', ...options })
const read = (command, args) => {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

function stop(message) {
  console.error(`Stopped: ${message}`)
  process.exit(1)
}

if (process.platform !== 'linux') stop('the AppImage can only be built on Linux.')
if (read('git', ['status', '--porcelain'])) stop('there are uncommitted changes. Commit them first, so the AppImage matches the release.')

// The AppImage has to come from exactly the commit GitHub builds the Windows installer from.
const tagged = read('git', ['rev-parse', `${tag}^{commit}`])
if (!tagged) stop(`there's no ${tag} tag. Tag the version bump with: git tag ${tag} && git push origin ${tag}`)
if (tagged !== read('git', ['rev-parse', 'HEAD'])) stop(`this isn't the commit ${tag} points at. Check it out with: git checkout ${tag}`)
if (!read('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`])) stop(`${tag} isn't on GitHub yet. Push it with: git push origin ${tag}`)

// A release people can already download is never changed by this script.
const draft = read('gh', ['release', 'view', tag, '--json', 'isDraft', '--jq', '.isDraft'])
if (draft === 'false') stop(`${tag} is already published.`)

// Builds the AppImage and checks the packaged app before anything goes up.
run('npm', ['run', 'test:packaged:linux'])

if (draft === null) {
  run('gh', ['release', 'create', tag, '--draft', '--verify-tag', '--title', `Encore ${version}`, '--notes', 'Release notes to come.'])
}
run('gh', ['release', 'upload', tag, ...FILES, '--clobber'])
console.log(`\nAdded the AppImage to the ${tag} draft. Publish it on GitHub once the Windows installer is there too.`)
