/**
 * Loads listening mode's build-time data on first use, in its own chunk: the spoken text
 * (`learnSpoken.generated.json`, built from the pack) and the audio manifest
 * (`learnAudio.manifest.json`, written by the audio build). Both are optional at runtime: a build
 * without spoken text has nothing to listen to, and a build without the manifest reads every unit with
 * the system voice. `import.meta.glob` keeps either file optional for the bundler too.
 */
import type { LearnAudioManifest, LearnSpokenFile } from './types'

export interface ListeningData {
  spoken: LearnSpokenFile | null
  manifest: LearnAudioManifest | null
}

const spokenModules = import.meta.glob<LearnSpokenFile>('../pack/learnSpoken.generated.json', { import: 'default' })
const manifestModules = import.meta.glob<LearnAudioManifest>('../pack/learnAudio.manifest.json', { import: 'default' })

async function firstModule<T>(modules: Record<string, () => Promise<T>>): Promise<T | null> {
  const load = Object.values(modules)[0]
  return load ? load() : null
}

let cached: Promise<ListeningData> | null = null

export function loadListeningData(): Promise<ListeningData> {
  if (!cached) {
    cached = (async () => {
      const [spoken, manifest] = await Promise.all([firstModule(spokenModules), firstModule(manifestModules)])
      return {
        spoken: spoken?.format === 'poutine.learn_spoken.v1' ? spoken : null,
        manifest: manifest?.format === 'poutine.learn_audio_manifest.v2' ? manifest : null,
      }
    })()
    cached.catch(() => {
      cached = null
    })
  }
  return cached
}
