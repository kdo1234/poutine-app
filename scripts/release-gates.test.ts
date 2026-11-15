import { describe, expect, it } from 'vitest'
import { recordRatchet } from '../src/test/ratchetRecord'
import { repoPackGaps } from './after-pack-notices.mjs'
import { exportComplianceGaps, repoPrivacyGaps } from './lib/privacyManifest.mjs'
import { repoUnlistedPackages } from './lib/unlistedDeps.mjs'
import { repoLiteralVersionHits } from './lib/versionSource.mjs'
import { repoGitPushArgvHits, repoNonAppleCryptoHits } from './mac-release-check.mjs'

describe('release build gates', () => {
  it('pins the pack, the privacy manifests and the single version source at zero', () => {
    const root = process.cwd()
    const pack = repoPackGaps(root)
    const privacy = repoPrivacyGaps(root)
    const privacyGaps = privacy.missing.length + privacy.drifted.length
    expect(pack.missing).toEqual([])
    expect(pack.ignored).toEqual([])
    expect(exportComplianceGaps(root)).toEqual([])
    expect([
      recordRatchet('PROD-3', 'knip-unlisted', repoUnlistedPackages(root).length),
      recordRatchet('PROD-3', 'pack-payload-produced', pack.ignored.length),
      recordRatchet('PROD-3', 'asar-dev-files', pack.devFiles),
      recordRatchet('PROD-3', 'mac-notarize-off-in-builder', pack.notarize),
      recordRatchet('PROD-3', 'ios-privacy-manifest-present', privacyGaps),
      recordRatchet('PROD-3', 'release-scripts-never-push', repoGitPushArgvHits(root)),
      recordRatchet('PROD-3', 'ios-non-apple-crypto', repoNonAppleCryptoHits(root)),
      recordRatchet('APP-6', 'literal-version-strings', repoLiteralVersionHits(root)),
    ]).toEqual([null, null, null, null, null, null, null, null])
  })
})
