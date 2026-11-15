// A directed loopback link between two soak peers: a TCP proxy that forwards to the
// target helper's CURRENT listening port. Each helper is told (set_peer_endpoint) to
// reach a peer through the link's stable port, so the soak can flap the network (drop
// every live connection and refuse new ones for a while, or reset mid-transfer) and a
// relaunched helper on a new port is picked up by re-targeting the link.
import net from 'node:net'

export class FlakyLink {
  constructor({ from, to, targetPort = 0 }) {
    this.from = from
    this.to = to
    this.targetPort = targetPort
    this.downUntil = 0
    this.sockets = new Set()
    this.stats = { connections: 0, refused: 0, cuts: 0, bytes: 0 }
    this.server = net.createServer((client) => this.#accept(client))
    this.server.on('error', () => {})
  }

  async listen() {
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.port = this.server.address().port
    return this.port
  }

  get down() { return Date.now() < this.downUntil }

  retarget(port) { this.targetPort = port }

  #accept(client) {
    if (this.down || !this.targetPort) {
      this.stats.refused += 1
      client.destroy()
      return
    }
    this.stats.connections += 1
    const upstream = net.connect(this.targetPort, '127.0.0.1')
    const pair = { client, upstream }
    this.sockets.add(pair)
    const drop = () => {
      client.destroy()
      upstream.destroy()
      this.sockets.delete(pair)
    }
    client.on('error', drop)
    upstream.on('error', drop)
    client.on('close', drop)
    upstream.on('close', drop)
    client.on('data', (chunk) => { this.stats.bytes += chunk.length })
    upstream.on('data', (chunk) => { this.stats.bytes += chunk.length })
    client.pipe(upstream)
    upstream.pipe(client)
  }

  /** Reset every live connection (a Wi-Fi drop mid-transfer). */
  cut() {
    this.stats.cuts += 1
    for (const { client, upstream } of this.sockets) {
      client.resetAndDestroy?.() ?? client.destroy()
      upstream.resetAndDestroy?.() ?? upstream.destroy()
    }
    this.sockets.clear()
  }

  /** Cut now and refuse new connections for `ms`. */
  takeDown(ms) {
    this.downUntil = Math.max(this.downUntil, Date.now() + ms)
    this.cut()
  }

  heal() { this.downUntil = 0 }

  async close() {
    this.cut()
    await new Promise((resolve) => this.server.close(() => resolve()))
  }
}
