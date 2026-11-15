/**
 * Settings → Components → Download sources on iPhone/iPad: the one Hugging Face
 * row, read from and saved through PoutineMLX (MobileHuggingFaceSourceStore: the
 * endpoint in UserDefaults, the origin-bound token in the iOS Keychain). The same
 * ComponentSourcesSettings renders it; Test source downloads the default model's
 * config.json through it (MobileHuggingFaceSourceTest).
 */
import { plainErrorCause } from '../domain/errorText/errorCore'
import { componentsActionFailure, type ComponentsActionResult, type ComponentSourceEcosystem, type ComponentSourceSaveRequest, type ComponentSourcesStatus, type ComponentSourceTestResult } from './componentPlatformTypes'
import { defaultMobileMlxModelId } from '../config/appConfig'
import type { PoutineMLXGetHuggingFaceSourceResponse, PoutineMLXSetHuggingFaceSourceRequest } from './nativeContracts.generated'

export function mobileComponentSourcesStatus(source: PoutineMLXGetHuggingFaceSourceResponse): ComponentSourcesStatus {
  return {
    rows: [{
      ecosystem: 'huggingface',
      label: 'Hugging Face',
      usedBy: 'The on-device models of this iPhone or iPad.',
      defaultUrl: source.defaultUrl,
      url: source.url ?? null,
      token: { saved: source.tokenSaved, ...(source.tokenOrigin ? { origin: source.tokenOrigin } : {}) },
      testArtifact: `${defaultMobileMlxModelId}/config.json`,
      testCheck: 'checks it is a model config',
    }],
    ollamaModels: '',
  }
}

/** Only the Hugging Face row exists on iPhone/iPad. */
export function mobileSourceSaveRequest(request: ComponentSourceSaveRequest): PoutineMLXSetHuggingFaceSourceRequest | ComponentsActionResult {
  if (request.ecosystem !== 'huggingface') return componentsActionFailure('huggingface-only')
  return { ...(request.url ? { url: request.url } : {}), ...(request.token !== undefined ? { token: request.token } : {}) }
}

/** Test source: only the Hugging Face row, through PoutineMLX.testHuggingFaceSource; a plugin failure is the result's message. */
export async function mobileComponentSourceTest(ecosystem: ComponentSourceEcosystem, test: () => Promise<ComponentSourceTestResult>): Promise<ComponentSourceTestResult> {
  if (ecosystem !== 'huggingface') return { ok: false, host: '', message: 'Only the Hugging Face source can be tested on this device.' }
  try {
    return await test()
  } catch (error) {
    return { ok: false, host: '', message: plainErrorCause(error) }
  }
}
