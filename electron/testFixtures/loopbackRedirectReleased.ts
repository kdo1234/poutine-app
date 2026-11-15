/**
 * Waits until the listener of a finished sign-in is really gone, for a test
 * that signs in again on the same redirect port.
 *
 * Closing a listening socket does not always release its port at once. While
 * any thread of the process is inside a spawn, the child holds a copy of every
 * open descriptor until its exec closes them, so the closed listener still
 * accepts connections and a bind of its port fails with EADDRINUSE for about
 * a millisecond. The node test project runs files in threads of one process and
 * many of them spawn, so a sign-in that binds right after the last one closed
 * can find the port "taken" and rightly register a new client. In the app a
 * person answers the sign-in dialog between two sign-ins.
 *
 * A dial binds nothing, so it cannot prolong the wait: once it is refused,
 * nothing listens on the port any more.
 */
import { connect } from 'node:net'
import { setTimeout as pause } from 'node:timers/promises'
import { allowSocketDial } from '../../src/test/socketGuard'

/** A dial a millisecond apart: a listener that never leaves fails with this message well inside the test timeout. */
const maxDials = 5_000

function dialIsRefused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ECONNREFUSED'))
  })
}

export async function loopbackRedirectReleased(redirectUri: string | undefined): Promise<void> {
  const port = Number(new URL(redirectUri ?? '').port)
  allowSocketDial(`127.0.0.1:${port}`)
  for (let dial = 0; dial < maxDials; dial += 1) {
    if (await dialIsRefused(port)) return
    await pause(1)
  }
  throw new Error(`something still listens on the redirect port ${port}`)
}
