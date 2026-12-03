// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { slashPath } from '../domain/vaultPathIdentity'

// UI-test launch switches change the whole process (`--poutine-ui-test-no-animations` turns UIKit animations off,
// IPadUsabilityTourUITests). They must exist only in DEBUG builds: a release app has no code that reads them,
// whatever arguments it is launched with. The app target has no SwiftPM test target, so this reads the source.

const root = process.cwd()
const appDelegate = 'ios/App/App/App/AppDelegate.swift'

/** The 1-based line numbers inside an `#if DEBUG` branch (up to its `#elseif`, `#else` or `#endif`), nesting included. */
function debugOnlyLines(source: string): Set<number> {
  const stack: boolean[] = []
  const inside = new Set<number>()
  source.split('\n').forEach((line, index) => {
    const directive = line.trim()
    if (/^#if\b/u.test(directive)) stack.push(/^#if DEBUG\s*$/u.test(directive))
    else if (/^#else(?:if)?\b/u.test(directive)) { stack.pop(); stack.push(false) }
    else if (/^#endif\b/u.test(directive)) stack.pop()
    else if (stack.some(Boolean)) inside.add(index + 1)
  })
  return inside
}

function linesMatching(source: string, pattern: RegExp): number[] {
  return source.split('\n').flatMap((line, index) => (pattern.test(line) ? [index + 1] : []))
}

function swiftFiles(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.swift'))
    .map((entry) => join(entry.parentPath, entry.name))
}

describe('iOS UI-test launch switches (DEBUG only)', () => {
  const source = readFileSync(join(root, appDelegate), 'utf8')
  const debug = debugOnlyLines(source)

  it('applies them in didFinishLaunching, before any scene exists, inside #if DEBUG', () => {
    const launch = source.slice(source.indexOf('didFinishLaunchingWithOptions'))
    const body = launch.slice(0, launch.indexOf('return true'))
    expect(body).toMatch(/^\s+UITestLaunchOptions\.applyAtLaunch\(\)$/mu)
    const calls = linesMatching(source, /UITestLaunchOptions\.applyAtLaunch\(\)/u)
    expect(calls).toHaveLength(1)
    for (const line of calls) expect(debug.has(line), `${appDelegate}:${line} runs outside #if DEBUG`).toBe(true)
  })

  it('turns animations off only for the launch argument, and only in DEBUG code', () => {
    const definition = linesMatching(source, /enum UITestLaunchOptions\b/u)
    expect(definition).toHaveLength(1)
    for (const line of definition) expect(debug.has(line)).toBe(true)
    expect(source).toMatch(/if arguments\.contains\(noAnimationsArgument\) \{ UIView\.setAnimationsEnabled\(false\) \}/u)
  })

  it('has no other app code that turns animations off or reads the argument', () => {
    const appSources = ['ios/App/App/App', 'ios/PoutinePlugins/Sources', 'ios/PoutineMobileCore/Sources'].flatMap(swiftFiles)
    for (const file of appSources) {
      const text = readFileSync(file, 'utf8')
      const fileDebug = debugOnlyLines(text)
      for (const line of linesMatching(text, /setAnimationsEnabled\(false\)|poutine-ui-test-no-animations/u)) {
        expect(slashPath(file).endsWith(appDelegate) && fileDebug.has(line), `${file}:${line} outside AppDelegate's DEBUG launch options`).toBe(true)
      }
    }
  })
})
