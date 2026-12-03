import { chmodSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { describeOnOs } from '../../src/test/skipPolicy.ts'
import vitestConfig from '../../vitest.config.ts'
import { builtSpeechHelper, prepareSpeechHelper } from './speechHelperPreparation.mjs'

const temp = useTempDirs('poutine-speech-helper-')

/** A checkout with the given helper builds, each `at` seconds after its Swift sources were written. */
function checkout(builds) {
  const root = temp.make()
  for (const dir of ['mac/BluetoothSyncHelper/Sources', 'ios/PoutineSpeechCore/Sources']) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, dir, 'Source.swift'), '')
    utimesSync(join(root, dir, 'Source.swift'), 1_000, 1_000)
  }
  for (const [config, at] of Object.entries(builds)) {
    const binary = join(root, 'mac/BluetoothSyncHelper/.build', config, 'PoutineSpeechHelper')
    mkdirSync(join(binary, '..'), { recursive: true })
    writeFileSync(binary, '')
    utimesSync(binary, 1_000 + at, 1_000 + at)
  }
  return root
}

const binaryIn = (root, config) => join(root, 'mac/BluetoothSyncHelper/.build', config, 'PoutineSpeechHelper')

describe('builtSpeechHelper', () => {
  it('takes the release build before the debug build, and says when neither exists', () => {
    const both = checkout({ release: 5, debug: 5 })
    expect(builtSpeechHelper(both, {})).toEqual({ path: binaryIn(both, 'release'), skipReason: '' })
    const debug = checkout({ debug: 5 })
    expect(builtSpeechHelper(debug, {})).toEqual({ path: binaryIn(debug, 'debug'), skipReason: '' })
    expect(builtSpeechHelper(checkout({}), {})).toEqual({ path: undefined, skipReason: 'the speech helper is not built (npm run mac:speech-helper:build)' })
  })

  it('reports a build older than its Swift sources as stale, and trusts POUTINE_SPEECH_HELPER as given', () => {
    const root = checkout({ debug: -5 })
    expect(builtSpeechHelper(root, {}).skipReason).toBe('the built speech helper is older than its Swift sources (npm run mac:speech-helper:build)')
    expect(builtSpeechHelper(root, { POUTINE_SPEECH_HELPER: '/elsewhere/PoutineSpeechHelper' })).toEqual({ path: '/elsewhere/PoutineSpeechHelper', skipReason: '' })
  })
})

describeOnOs(['darwin', 'linux'], 'the stand-in helper is a shebang script')('prepareSpeechHelper', () => {
  /** A stand-in helper that exits `code` when called with exactly `--prepare-recognition`, else 9. */
  function helper(code) {
    const path = join(temp.make(), 'PoutineSpeechHelper')
    writeFileSync(path, `#!/bin/sh\n[ "$*" = "--prepare-recognition" ] && exit ${code}\nexit 9\n`)
    chmodSync(path, 0o755)
    return path
  }

  it('runs the helper with --prepare-recognition and reports how long it took', async () => {
    const lines = []
    expect(await prepareSpeechHelper(helper(0), { log: (line) => lines.push(line) })).toBe(true)
    expect(lines).toEqual([expect.stringMatching(/^\[speech-helper\] text recognition prepared in \d+\.\d s$/u)])
  })

  it('only warns when the preparation fails: the app prepares again', async () => {
    const lines = []
    expect(await prepareSpeechHelper(helper(3), { log: (line) => lines.push(line) })).toBe(false)
    expect(lines).toEqual(['[speech-helper] warning: text recognition was not prepared (exit 3); the app prepares it on the first page'])
  })
})

describe('the native-vision project (vitest.config.ts)', () => {
  it('runs the real-Vision test only after the globalSetup that prepares its helper', () => {
    const projects = vitestConfig.test.projects
    const project = (name) => projects.find((candidate) => candidate.test.name === name).test
    expect(projects.filter((candidate) => candidate.test.globalSetup).map((candidate) => candidate.test.name)).toEqual(['native-vision'])
    expect(project('native-vision')).toMatchObject({ environment: 'node', include: ['electron/pageOcrRealVision.test.ts'], globalSetup: ['./scripts/lib/speechHelperGlobalSetup.mjs'] })
    expect(project('node').exclude).toContain('electron/pageOcrRealVision.test.ts')
  })
})
