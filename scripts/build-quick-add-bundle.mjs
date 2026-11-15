#!/usr/bin/env node
/**
 * RULE-1 / RULE-2: bundles the one quick-add parser (src/domain/quickAddBundleEntry.ts and
 * src/domain/quickAddTokens.ts with what it imports) into one self-contained script for
 * JavaScriptCore, embedded as a Swift string in
 * ios/PoutineMobileCore/Sources/PoutineCapture/PoutineQuickAddBundle.generated.swift, so an iOS
 * native capture reads its title's dates, urgency and tags with the same code as the app
 * (docs/quick-add-design.md, unit 7). The shared build is scripts/lib/jscBundle.mjs.
 *
 * Usage: npm run quick-add-bundle:generate; `--check` (npm run quick-add-bundle:check, part of
 * generated:check) fails when the committed file is stale; `--print` writes the bundle to stdout.
 */
import { buildJscBundleSource, jscBundleSwift, runJscBundleCli } from './lib/jscBundle.mjs'

export const quickAddBundleEntry = 'src/domain/quickAddBundleEntry.ts'
export const quickAddBundleSwiftPath = 'ios/PoutineMobileCore/Sources/PoutineCapture/PoutineQuickAddBundle.generated.swift'

export function buildQuickAddBundleSource() {
  return buildJscBundleSource({ entry: quickAddBundleEntry })
}

export function buildQuickAddBundleSwift(source) {
  return jscBundleSwift({
    source,
    script: 'scripts/build-quick-add-bundle.mjs',
    entry: quickAddBundleEntry,
    generateCommand: 'npm run quick-add-bundle:generate',
    checkCommand: 'quick-add-bundle:check',
    typeName: 'PoutineQuickAddBundle',
    doc: `/// The one quick-add parser (src/domain/quickAddTokens.ts), bundled for JavaScriptCore:
/// \`QuickAddReader\` evaluates it once and calls \`globalThis.PoutineQuickAdd\`.`,
  })
}

if (import.meta.main) {
  await runJscBundleCli({
    buildSource: buildQuickAddBundleSource,
    buildSwift: buildQuickAddBundleSwift,
    swiftPath: quickAddBundleSwiftPath,
    staleMessage: `${quickAddBundleSwiftPath} is out of date (RULE-2: generated code is never hand-edited; RULE-1: iOS captures must read titles with the current parser). Run npm run quick-add-bundle:generate.`,
    upToDateMessage: 'The quick-add parser bundle is up to date.',
  })
}
