// Loads the email-born person id code (SHA-256; src/domain/personEmailBornId.ts)
// after first paint instead of in the startup bundle. The loaded module is a
// stateless code cache (no vault state), shared by every vault. A rejected
// load is dropped so the next call tries again.
import { lazyModule } from '../domain/lazyModule'

type EmailBornIdModule = typeof import('../domain/personEmailBornId')

const loadEmailBornPersonIds = lazyModule(() => import('../domain/personEmailBornId'))

export function preloadEmailBornPersonIds(): Promise<EmailBornIdModule> {
  return loadEmailBornPersonIds()
}
