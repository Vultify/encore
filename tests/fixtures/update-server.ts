import { createHash, randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

export interface UpdateServer {
  // An update config for Encore's ENCORE_UPDATE_CONFIG, pointing at this server.
  configPath: string
  // Every path Encore asked for, in order.
  requests: string[]
  close: () => Promise<void>
}

// What a release offers each system: the feed Encore reads, and the file it downloads.
export const FEED = process.platform === 'win32' ? 'latest.yml' : 'latest-linux.yml'
export const INSTALLER = process.platform === 'win32' ? 'Encore-Setup.exe' : 'Encore-x86_64.AppImage'

interface UpdateServerOptions {
  version: string
  // Answers every request with this status instead, like GitHub does for a repo it can't find.
  failWith?: number
  // Lists the wrong checksum for the installer, so its download fails the check.
  corrupt?: boolean
}

// Stands in for GitHub Releases: the feed names the newest version, and the installer (or AppImage) is a made-up
// file that is never run. Its config keeps downloads in their own cache folder, apart from the real Encore's.
export async function startUpdateServer(dir: string, { version, failWith, corrupt = false }: UpdateServerOptions): Promise<UpdateServer> {
  const installer = randomBytes(256 * 1024)
  const sha512 = createHash('sha512')
    .update(corrupt ? randomBytes(16) : installer)
    .digest('base64')
  const latest = [
    `version: ${version}`,
    'files:',
    `  - url: ${INSTALLER}`,
    `    sha512: ${sha512}`,
    `    size: ${installer.length}`,
    `path: ${INSTALLER}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-11-19T00:00:00.000Z'"
  ].join('\n')

  const requests: string[] = []
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    requests.push(path)
    if (failWith) {
      response.writeHead(failWith).end()
    } else if (path === `/${FEED}`) {
      response.writeHead(200, { 'content-type': 'text/yaml' }).end(latest)
    } else if (path === `/${INSTALLER}`) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': installer.length }).end(installer)
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  const configPath = join(dir, 'update-config.yml')
  writeFileSync(configPath, `provider: generic\nurl: http://127.0.0.1:${port}/\nupdaterCacheDirName: encore-updater-test\n`)

  return {
    configPath,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}
