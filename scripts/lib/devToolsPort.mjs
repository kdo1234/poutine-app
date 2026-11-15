import { splitLines } from './splitLines.mjs'
// The DevTools port a Chromium/Electron app chose for `--remote-debugging-port=0`.
//
// A harness that picks a free port first (listen on 0, read the port, close) and then hands it to
// the app races every other socket on the machine: the port is free again between the close and
// the app's bind, and under load another process can take it (S31f). With port 0 the app binds
// an ephemeral port itself and prints `DevTools listening on ws://127.0.0.1:PORT/devtools/browser/…`
// on stderr; the harness waits on that line.

const listeningLine = /DevTools listening on ws:\/\/[^\s/]+:(\d+)\//

/** The port in one line of the app's stderr, or null when the line is not the DevTools one. */
export function devToolsPortFromLine(line) {
  const match = listeningLine.exec(line)
  if (!match) return null
  const port = Number(match[1])
  return port > 0 && port < 65536 ? port : null
}

/**
 * Resolves with the port from the first DevTools line on `stream` (chunks may split a line).
 * Rejects when the stream ends first or `timeoutMs` passes; the caller races it with the app's exit.
 */
export function waitForDevToolsPort(stream, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    let pending = ''
    const finish = (settle) => {
      clearTimeout(timer)
      stream.off('data', onData)
      stream.off('end', onEnd)
      settle()
    }
    const onData = (chunk) => {
      const lines = splitLines((pending + chunk.toString('utf8')))
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const port = devToolsPortFromLine(line)
        if (port) return finish(() => resolve(port))
      }
    }
    const onEnd = () => {
      const port = devToolsPortFromLine(pending)
      finish(() => (port ? resolve(port) : reject(new Error('stderr ended before the DevTools listening line'))))
    }
    const timer = setTimeout(() => finish(() => reject(new Error(`no DevTools listening line on stderr within ${timeoutMs} ms`))), timeoutMs)
    stream.on('data', onData)
    stream.on('end', onEnd)
  })
}
