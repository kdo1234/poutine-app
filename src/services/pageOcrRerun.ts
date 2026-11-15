import { nowIso } from '../domain/dateKeys'
import type { SourceRecord } from '../domain/types'
import { readSetting } from '../domain/settings/readSetting'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { corePlatformApi, platformMethod } from '../platform/platformApi'
import { rerunPageOcrWith, type PageOcrEngine } from './pageOcr'
import { windowSourcePageStore } from './sourcePageWindowPort'
import { readVaultTextIfPresent } from './vaultFileRead'
import { isMissingFileError } from '../domain/errorText/errorCore'

/**
 * Re-run OCR on one page (CAM-4's page action): appends a run of `engine` and chooses the page's
 * reading again by D8. On the Mac main runs it (Vision and Ollama are there); on iPhone and iPad
 * Vision runs in the web view through the platform recognizer and Ollama is refused.
 */
export async function rerunPageOcr(vaultPath: string, sourceId: string, pageId: string, engine: PageOcrEngine): Promise<SourceRecord> {
  const inMain = platformMethod('rerunPageOcr')
  if (inMain) return inMain(vaultPath, sourceId, pageId, engine)
  const readBinaryFile = platformMethod('readBinaryFile')
  return rerunPageOcrWith({
    store: windowSourcePageStore(vaultPath),
    readText: (path) => readVaultTextIfPresent(joinVaultPath(vaultPath, path)),
    readBytes: async (path) => {
      if (!readBinaryFile) return null
      return readBinaryFile(joinVaultPath(vaultPath, path)).catch((error: unknown) => {
        if (isMissingFileError(error)) return null
        throw error
      })
    },
    // The threshold matters when the page holds an Ollama run a Mac stored: this device's own setting decides (D8).
    engines: { vision: platformMethod('recognizePage'), ollama: null, threshold: readSetting(await corePlatformApi()?.readAppSettings(), 'ocrAgreementThreshold') },
    now: nowIso,
  }, sourceId, pageId, engine)
}
