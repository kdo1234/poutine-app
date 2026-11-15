import { it } from 'vitest'

// Never finishes importing: the top-level await stays pending, so the file is queued but never
// collected or started (a file that stalls a run before its first test).
await new Promise(() => {})

it('is never collected', () => {})
