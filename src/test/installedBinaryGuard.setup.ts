import { afterAll } from 'vitest'
import { changedInstalled, installedChangeMessage, installedPaths, stampInstalled } from './installedBinaryGuard'

const before = stampInstalled(installedPaths())
afterAll(() => {
  const changed = changedInstalled(before)
  if (changed.length > 0) throw new Error(installedChangeMessage(changed))
})
