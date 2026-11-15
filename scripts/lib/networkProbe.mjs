// Tells a gate step that failed because the machine has no network from one that failed for another reason.
// Semgrep (rules from semgrep.dev) and OSV-Scanner (advisories from api.osv.dev) both need the network and
// exit with a bare status when they cannot reach it; the step then names the cause instead.
import { lookup } from 'node:dns/promises'

/** Why `host` cannot be reached, or null when its name resolves. */
export async function offlineCause(host, resolve = lookup) {
  try {
    await resolve(host)
    return null
  } catch (error) {
    return `cannot resolve ${host}: ${error?.code ?? error?.message ?? 'unknown error'}`
  }
}
