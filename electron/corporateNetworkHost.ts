import { join } from 'node:path'
import { getCACertificates } from 'node:tls'
import { app } from 'electron'
import { createCorporateNetwork, writeCaBundles } from './corporateNetwork'
import { fetchOnlySessionFor, sessionFetch } from './fetchOnlySession'
import { logElectronError } from './logger'

/**
 * The app's corporate-network owner (electron/corporateNetwork.ts): Chromium resolves the
 * system proxy/PAC (through main's fetch-only HTTP session), and the CAs the macOS trust settings add are written once per launch to
 * `<userData>/network/` for the children. A bundle that cannot be written is logged and the
 * children run with their own trust stores.
 */
const mainHttpSession = fetchOnlySessionFor('poutine-main-http')

/**
 * Main's own HTTP client (model providers, key checks, MCP servers and their
 * sign-in): Chromium's stack, so the system proxy/PAC and a company CA in the macOS
 * keychain apply (electron/fetchOnlySession.ts). Loopback-only clients keep Node's fetch.
 */
export const mainHttpFetch = (url: string, init?: RequestInit): Promise<Response> => sessionFetch(mainHttpSession(), url, init)

export const corporateNetwork = createCorporateNetwork({
  resolveProxy: (url) => mainHttpSession().resolveProxy(url),
  caBundle: () => {
    try {
      return writeCaBundles(join(app.getPath('userData'), 'network'), { system: getCACertificates('system'), bundled: getCACertificates('bundled') })
    } catch (error) {
      logElectronError('corporate-network-ca-bundle', error)
      return null
    }
  },
})
