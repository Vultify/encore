import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

// Runs the built Encore Server (npm run build:server) as its own process, the way the Docker image does, with its
// data and music in the given folder.

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })

export interface RunningServer {
  readonly setupToken: string
  url: string
  process: ChildProcess
  stop: () => Promise<void>
}

// A port can be given to start the same server again where browsers already know it, and settings to change it.
export async function startServer(dir: string, port?: number, settings: Record<string, string> = {}): Promise<RunningServer> {
  port ??= await freePort()
  const child = spawn(process.execPath, [resolve('server/dist/index.mjs')], {
    env: { ...process.env, PORT: String(port), ENCORE_DATA_DIR: join(dir, 'data'), ENCORE_MUSIC_DIR: join(dir, 'music'), ...settings },
    // Its output is read as it comes, so a full pipe can't stall it, and kept to explain a failed start.
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.stdout!.on('data', (chunk) => (output += chunk))
  child.stderr!.on('data', (chunk) => (output += chunk))
  const url = `http://127.0.0.1:${port}`
  for (let tries = 0; ; tries++) {
    const ready = await fetch(`${url}/api/status`).then((response) => response.ok, () => false)
    if (ready) break
    if (tries > 100 || child.exitCode !== null) throw new Error(`Encore Server did not start:\n${output}`)
    await new Promise((wait) => setTimeout(wait, 100))
  }
  return {
    get setupToken() {
      return readFileSync(join(settings.ENCORE_DATA_DIR ?? join(dir, 'data'), 'setup-token'), 'utf8').trim()
    },
    url,
    process: child,
    stop: () =>
      new Promise((done) => {
        if (child.exitCode !== null) return done()
        child.once('exit', () => done())
        child.kill('SIGTERM')
      })
  }
}
