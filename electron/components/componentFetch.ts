import { fetchWhenOnline } from '../../src/domain/networkReachability'
import { fetchOnlySession } from '../fetchOnlySession'
import type { ComponentFetch } from './componentInstaller'

/**
 * The component owner's HTTP client in the app: Chromium's network stack through a
 * dedicated in-memory session, so the system proxy/PAC and the macOS trust store
 * (a company CA in front of Artifactory) apply. Nothing is cached or shared with
 * the app window. Created on first use (sessions need the app to be ready), with the
 * fetch-only session policy. A `redirect: 'manual'` request (componentInstaller's token
 * rule: the Authorization goes only to the token's origin) gets each redirect back as a
 * 3xx Response with its Location. While the one reachability owner says offline (D2), a request to an
 * internet host waits for the network (`fetchWhenOnline`) instead of failing, so component and model
 * downloads resume on their own.
 */
const componentsPartition = 'poutine-components'

export const electronComponentFetch: ComponentFetch = fetchWhenOnline(fetchOnlySession(componentsPartition))
