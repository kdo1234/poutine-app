import net from 'node:net'
import { expect, it } from 'vitest'

// The node project reuses a worker for many files. A check registered only by the first file's setup never runs
// for a later file, so this holds in the node project, where this file is almost never the first in its worker.
it.fails('fails a test that swallowed a refused dial, in every file a reused worker runs (NET-GUARD)', () => {
  expect(() => net.connect(1, '127.0.0.1')).toThrow('Unexpected network dial')
})
