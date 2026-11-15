#!/usr/bin/env node
/**
 * READ-6 / RULE-2: bundles the device index (src/services/deviceIndex/indexBundleEntry.ts and
 * every module it imports: the shared index writer and readers, the read-model op registry,
 * the schema, indexer and list SQL, the object parsers) into one self-contained script for
 * JavaScriptCore, embedded as a Swift string in
 * swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift. The iOS
 * owner evaluates it in its writer's and readers' contexts: the index logic stays TypeScript,
 * the same code the desktop's index service runs (the shared JavaScriptCore bundle build:
 * scripts/lib/jscBundle.mjs).
 *
 * Usage: npm run index-bundle:generate; `--check` (npm run index-bundle:check, part of
 * generated:check) fails when the committed file is stale; `--print` writes the bundle to
 * stdout (src/services/deviceIndex/indexBundle.test.ts runs it).
 */
import { buildJscBundleSource, jscBundleSwift, runJscBundleCli } from './lib/jscBundle.mjs'

export const indexBundleEntry = 'src/services/deviceIndex/indexBundleEntry.ts'
export const indexBundleSwiftPath = 'swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift'

export function buildIndexBundleSource() {
  return buildJscBundleSource({ entry: indexBundleEntry })
}

export function buildIndexBundleSwift(source) {
  return jscBundleSwift({
    source,
    script: 'scripts/build-index-bundle.mjs',
    entry: indexBundleEntry,
    generateCommand: 'npm run index-bundle:generate',
    checkCommand: 'index-bundle:check',
    typeName: 'PoutineIndexBundle',
    access: 'public',
    doc: `/// The device index's TypeScript (the shared writer, readers and read-model registry), bundled for
/// JavaScriptCore: \`IndexEngineContext\` evaluates it in each owner thread's context and calls
/// \`globalThis.PoutineIndexEngine\` (READ-6).`,
  })
}

if (import.meta.main) {
  await runJscBundleCli({
    buildSource: buildIndexBundleSource,
    buildSwift: buildIndexBundleSwift,
    swiftPath: indexBundleSwiftPath,
    staleMessage: `${indexBundleSwiftPath} is out of date (RULE-2: generated code is never hand-edited; READ-6: iOS must run the current index code). Run npm run index-bundle:generate.`,
    upToDateMessage: 'The device index bundle is up to date.',
  })
}
