import { deviceIndexTransport } from '../../deviceIndexService'
import { createReadModelClient } from './client'
import { ReadModelUnavailableError, type ReadModelReader } from './types'

/**
 * The reader a vault's write pipeline uses for the reads that follow one of its writes (a
 * note's image cleanup after its save): the window's client over the device index, scoped to
 * the vault — the write's read-model step already waited until the owner indexed it
 * (read-your-writes, `awaitDeviceIndexWrites`). Without a device index every read is
 * unavailable.
 */
export function writeFollowUpReader(vaultId: () => string): ReadModelReader {
  const transport = deviceIndexTransport()
  const client = transport ? createReadModelClient(transport) : null
  const reader = (scope: string | null): ReadModelReader => ({
    get scope() {
      return scope ?? vaultId()
    },
    query: (op, args, options) => (client ? client.query(op, args, scope ?? vaultId(), options) : Promise.reject(new ReadModelUnavailableError([scope ?? vaultId()]))),
    withScope: (next) => (client ? client.reader(next) : reader(typeof next === 'string' ? next : null)),
  })
  return reader(null)
}
