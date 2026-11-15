#!/usr/bin/env node
/**
 * RULE-1 / RULE-2: bundles the person identity rules (src/domain/personIdentityBundleEntry.ts and
 * what it imports: email normalization, email-born ids, the random id and the auto-merge
 * survivor) into one self-contained script for JavaScriptCore, embedded as a Swift string in
 * swift/PoutineSyncCore/Sources/PoutineSyncCore/PoutinePersonBundle.generated.swift. Swift calls
 * it through an injected JSBundleRuntime (SYNC-5). Not the merge engine.
 *
 * Usage: npm run person-bundle:generate; `--check` (npm run person-bundle:check, part of
 * generated:check) fails when the committed file is stale; `--print` writes the bundle to stdout.
 */
import { buildJscBundleSource, jscBundleSwift, runJscBundleCli } from './lib/jscBundle.mjs'

export const personBundleEntry = 'src/domain/personIdentityBundleEntry.ts'
export const personBundleSwiftPath = 'swift/PoutineSyncCore/Sources/PoutineSyncCore/PoutinePersonBundle.generated.swift'

// ids.ts imports objectStorage.ts, whose load reads the whole kind registry. The person bundle
// only mints ids (createShortId); it never classifies one. Stub the module so a kind edit does
// not rebuild these rules.
const objectStorageStub = {
  name: 'person-bundle-object-storage-stub',
  setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)objectStorage(?:\.ts)?$/ }, () => ({ path: 'objectStorage.ts', namespace: 'person-bundle-object-storage' }))
    builder.onLoad({ filter: /.*/, namespace: 'person-bundle-object-storage' }, () => ({
      contents: 'export function isConfiguredObjectId(): boolean { throw new Error("the person identity bundle does not classify object ids") }\n',
      loader: 'ts',
    }))
  },
}

export function buildPersonBundleSource() {
  return buildJscBundleSource({ entry: personBundleEntry, plugins: [objectStorageStub] })
}

export function buildPersonBundleSwift(source) {
  return jscBundleSwift({
    source,
    script: 'scripts/build-person-bundle.mjs',
    entry: personBundleEntry,
    generateCommand: 'npm run person-bundle:generate',
    checkCommand: 'person-bundle:check',
    typeName: 'PoutinePersonBundle',
    doc: `/// The person identity rules (src/domain/personEmail.ts, personIds.ts, personEmailBornId.ts), bundled
/// for JavaScriptCore: \`PersonIdentity\` evaluates this once and calls \`globalThis.PoutinePersonIdentity\` (RULE-1).`,
  })
}

if (import.meta.main) {
  await runJscBundleCli({
    buildSource: buildPersonBundleSource,
    buildSwift: buildPersonBundleSwift,
    swiftPath: personBundleSwiftPath,
    staleMessage: `${personBundleSwiftPath} is out of date (RULE-2: generated code is never hand-edited; RULE-1: Swift must run the current person identity rules). Run npm run person-bundle:generate.`,
    upToDateMessage: 'The person identity bundle is up to date.',
  })
}
