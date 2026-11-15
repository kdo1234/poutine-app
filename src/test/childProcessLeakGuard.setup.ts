import { afterAll, afterEach, beforeEach } from 'vitest'
import { beginTest, checkAfterFile, checkAfterTest, installChildProcessTracking } from './childProcessLeakGuard'

installChildProcessTracking()
// Tests of a concurrent suite overlap, so a child cannot be told from a sibling's: the file check covers them.
beforeEach(({ task }) => { if (!task.concurrent) beginTest() })
afterEach(({ task }) => { if (!task.concurrent) return checkAfterTest() })
afterAll(checkAfterFile)
