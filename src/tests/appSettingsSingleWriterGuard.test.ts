// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// APP-5, STORE-9: `settings/app-settings.json` has one mobile writer, the web view's settings writer
// (capacitorPlatformApi / mobileSettingsFiles). Swift reads the file and asks the web view to save a
// change; a Swift file that names the file and also writes files would be a second writer racing the
// first, with its own key order and its own failure rule.

const swiftRoots = ['ios/PoutinePlugins/Sources', 'ios/PoutineMobileCore/Sources', 'ios/App/App/App', 'swift', 'mac']
const skippedDirectories = new Set(['public', '.build', 'DerivedData', 'Tests', 'node_modules'])
/** A Swift line that names the settings file: its relative-path constant or its literal name. */
const settingsFileReference = /\bappSettingsRelativePath\b|"settings\/app-settings\.json"/u
/** A Swift line that writes a file. */
const fileWrite = /\bwriteText\s*\(|\.write\s*\(to:|\bJSONSerialization\.data\s*\(|\bcreateFile\s*\(|\breplaceItem(?:At)?\s*\(|\bwriteData\s*\(/u

function settingsFileWriters(files: ReadonlyMap<string, string>): string[] {
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*\/\//u.test(line)).join('\n')
  return [...files].filter(([, text]) => settingsFileReference.test(code(text)) && fileWrite.test(code(text))).map(([path]) => path).sort()
}

function swiftSources(): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(repoRoot, directory))) {
      const path = join(directory, entry)
      if (statSync(join(repoRoot, path)).isDirectory()) {
        if (!skippedDirectories.has(entry)) walk(path)
      } else if (entry.endsWith('.swift') && !entry.endsWith('.generated.swift')) {
        out.set(path, readFileSync(join(repoRoot, path), 'utf8'))
      }
    }
  }
  for (const root of swiftRoots) walk(root)
  return out
}

describe('app-settings.json has one mobile writer (APP-5)', () => {
  it('no Swift source both names the file and writes files', () => {
    expect(settingsFileWriters(swiftSources())).toEqual([])
  })

  it('recognises a Swift writer of the file', () => {
    const writer = 'let path = SettingFile.appSettingsRelativePath\ntry session.writeText(text, to: path)\n'
    const reader = '// writeText(x)\nlet path = SettingFile.appSettingsRelativePath\nlet data = try Data(contentsOf: url)\n'
    expect(settingsFileWriters(new Map([['Writer.swift', writer], ['Reader.swift', reader]]))).toEqual(['Writer.swift'])
  })
})
