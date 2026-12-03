import { browserClipPortFor, defaultBrowserClipPort } from '../../browserClipPort'
import { generatedPlatformCapabilities } from '../../../src/domain/poutineRules'

/** The Chromium clip server on a normal Linux profile. A temporary profile never binds the default clip port. */
export function linuxClipServerPort(options: { env: NodeJS.ProcessEnv; isTemporaryProfile: boolean }): number | null {
  if (!generatedPlatformCapabilities('linux').browserClip) return null
  const port = browserClipPortFor(options)
  if (options.isTemporaryProfile && port === defaultBrowserClipPort) return null
  return port
}
