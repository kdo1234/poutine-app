// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { transcriptBackends } from '../config/appConfig'
import type { PlatformApi } from '../platform/platformApiTypes'
import { appleSpeechAnalyzerEngine } from '../services/engines/speechEngines'

describe('user guide dictation backends', () => {
  const guide = readFileSync('docs/user-guide.md', 'utf8')
  const section = guide.slice(guide.indexOf('## Dictation'), guide.indexOf('## In-App Browser'))

  it('lists the same backend ids as transcriptBackends, each optional one with its setup string', () => {
    const ids = [...section.matchAll(/`([a-z0-9-]+)`/gu)].map((match) => match[1])
    expect([...ids].sort()).toEqual(transcriptBackends.map((backend) => backend.id).sort())
    for (const backend of transcriptBackends) {
      expect(section, backend.id).toContain(backend.setup)
    }
    expect(section).toContain('only backend on iPhone and iPad')
  })

  it('technical guide names the stored default backend id and the engine id it runs on', () => {
    const technical = readFileSync('docs/technical-guide.md', 'utf8')
    const line = technical.split('\n').find((text) => text.startsWith('Speech engines implement')) ?? ''
    const storedDefault = transcriptBackends[0]?.id
    expect(line).toContain(`stored default backend is \`${storedDefault}\``)
    expect(line).toContain(`engine id \`${appleSpeechAnalyzerEngine({} as PlatformApi).id}\``)
  })
})
