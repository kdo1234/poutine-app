// scripts/dev/daemon-lib.mjs - the daemon plumbing tsrefs.mjs and swiftrefs.mjs share: a per-worktree Unix socket
// under the system temp folder, a JSON-line request/response protocol, a daemon that exits after 30 idle minutes, and
// a client that starts the daemon on first use and prints progress while it starts.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { hostPlatform } from '../../electron/platform/host.ts'
import { nodePinInstall, pinnedNodePath } from '../lib/nodePin.mjs'

/** Windows refuses an AF_UNIX listen on a drive path (EACCES). A named pipe carries the same line protocol. */
export function daemonEndpoint(filePath) {
  if (hostPlatform() !== 'win32') return filePath
  const parts = filePath.split('\\').join('/').split('/').filter(Boolean)
  const base = parts.slice(-2).join('-').replace(/[^A-Za-z0-9._-]/g, '_')
  return `\\\\.\\pipe\\${base}`
}

export const IDLE_MS = 30 * 60 * 1000

/** The worktree root above `start` (the dir holding tsconfig.app.json), or null. */
export function findRoot(start) {
  let root = start
  while (!existsSync(join(root, 'tsconfig.app.json'))) {
    const parent = resolve(root, '..')
    if (parent === root) return null
    root = parent
  }
  return root
}

/** Socket helpers for a tool: `<tmpdir>/poutine-<tool>/<hash of root>.sock`; POUTINE_<TOOL>_SOCK_DIR overrides the dir (tests). */
export function socketPaths(tool) {
  const sockDir = process.env[`POUTINE_${tool.toUpperCase()}_SOCK_DIR`] ?? join(tmpdir(), `poutine-${tool}`)
  return { sockDir, sockPath: (root) => join(sockDir, `${createHash('sha1').update(root).digest('hex').slice(0, 16)}.sock`) }
}

/** One request to a running daemon; rejects when none answers. */
export function ask(path, argv) {
  return new Promise((res, rej) => {
    const sock = net.connect(daemonEndpoint(path))
    let buf = ''
    sock.on('connect', () => sock.write(`${JSON.stringify({ argv })}\n`))
    sock.on('data', (d) => { buf += d })
    sock.on('end', () => { try { res(JSON.parse(buf)) } catch (e) { rej(e) } })
    sock.on('error', rej)
  })
}

/**
 * Serves `handle(argv) -> {code, text}` on the socket, one request at a time. `cleanup` runs on exit (kill child
 * servers); `listenDelayMs` is a test hook that delays listening to stand in for a slow start.
 */
export function serve({ sockDir, path, handle, cleanup = () => {}, listenDelayMs = 0, name }) {
  mkdirSync(sockDir, { recursive: true })
  try { unlinkSync(path) } catch {
    // best-effort: no leftover socket to remove
  }
  let idle = setTimeout(() => process.exit(0), IDLE_MS)
  let chain = Promise.resolve()
  const server = net.createServer((sock) => {
    let buf = ''
    sock.on('data', (d) => {
      buf += d
      if (!buf.includes('\n')) return
      clearTimeout(idle); idle = setTimeout(() => process.exit(0), IDLE_MS)
      const request = buf
      chain = chain.then(async () => {
        let res
        try { res = await handle(JSON.parse(request).argv) } catch (e) { res = { code: 2, text: `${name} daemon error: ${e?.stack ?? e}` } }
        sock.end(`${JSON.stringify(res)}\n`)
      })
    })
  })
  writeFileSync(`${path}.pid`, `${process.pid}`)
  setTimeout(() => server.listen(daemonEndpoint(path)), listenDelayMs)
  const gone = () => {
    cleanup()
    try { unlinkSync(path) } catch {
      // best-effort: the socket file is already gone
    }
    try { unlinkSync(`${path}.pid`) } catch {
      // best-effort: the pid file is already gone
    }
  }
  process.on('SIGTERM', () => { gone(); process.exit(0) })
  process.on('SIGINT', () => { gone(); process.exit(0) })
  process.on('exit', gone)
}

/**
 * The client: asks the daemon, starting it (`<pinned node> <self> --daemon <root>`, scripts/lib/nodePin.mjs) when none
 * answers, then polls every 500 ms for up to `tries` polls. While it waits it prints `progressText(seconds)` to stderr
 * every `progressSecs` seconds. Returns the {code, text} answer, or null when the daemon never answered; code 69 names
 * the install command when the pinned node is missing.
 */
export async function askOrStart({ tool, self, root, path, argv, tries, progressSecs = 0, progressText = () => '' }) {
  try { return await ask(path, argv) } catch {
    // best-effort: a daemon that is not listening yet is started
  }
  const node = pinnedNodePath() // the pinned node of the tool's own checkout
  if (!existsSync(node)) return { code: 69, text: `${tool}: the pinned node is not installed at ${node}; install it with ${nodePinInstall}` }
  mkdirSync(join(path, '..'), { recursive: true })
  const log = openSync(path.replace(/\.sock$/, '.log'), 'a')
  spawn(node, [self, '--daemon', root], { detached: true, stdio: ['ignore', log, log], cwd: tmpdir() }).unref()
  const t0 = Date.now(); let said = 0; let r = null
  for (let i = 0; i < tries && !r; i += 1) {
    await new Promise((ok) => setTimeout(ok, 500))
    try { r = await ask(path, argv) } catch {
      // best-effort: a daemon that is not answering yet is asked again
    }
    const secs = (Date.now() - t0) / 1000
    if (!r && progressSecs && secs - said >= progressSecs) { said = secs; console.error(progressText(Math.round(secs))) }
  }
  return r
}

/** Common start of a tool's main(): runs `daemon(root)` for `--daemon <root>` (and returns null), else returns {argv, root} for the worktree above the cwd. */
export function bootstrap(tool, daemon) {
  const argv = process.argv.slice(2)
  if (argv[0] === '--daemon') { daemon(argv[1]); return null }
  const root = findRoot(process.cwd())
  if (!root) { console.error(`${tool}: run it inside a Poutine worktree`); process.exit(64) }
  return { argv, root }
}
