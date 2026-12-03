import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { joinUnderPath } from '../src/domain/vaultPathIdentity'

/**
 * `xcrun`'s environment for Apple's full-Xcode tools (the Safari web extension converter).
 * When the active developer folder is the Command Line Tools, `xcrun` finds no converter,
 * and switching it takes `sudo xcode-select --switch`, which a user without admin rights
 * cannot run. `DEVELOPER_DIR` picks Xcode for this one call instead: the system copy, else
 * one the user dragged into ~/Applications. No Xcode found: empty (xcrun's own choice).
 */
export function xcodeDeveloperEnv(exists: (path: string) => boolean = existsSync, home = homedir()): Record<string, string> {
  const candidates = ['/Applications/Xcode.app', joinUnderPath(home, 'Applications/Xcode.app')].map((app) => joinUnderPath(app, 'Contents/Developer'))
  const found = candidates.find((dir) => exists(joinUnderPath(dir, 'usr/bin/xcodebuild')))
  return found ? { DEVELOPER_DIR: found } : {}
}
