#!/usr/bin/env node
/**
 * Validates poutine rules and regenerates non-TypeScript artifacts:
 * - docs/navigation-registry.generated.md (documentation)
 * - src/domain/quickCaptureRules.generated.ts (web quick-capture descriptors)
 * - ios/PoutineMobileCore/Sources/PoutineCapture/QuickCaptureRules.generated.swift (native quick-capture descriptors)
 * - ios/PoutineMobileCore/Sources/PoutineCapture/CaptureRecordSchemas.generated.swift (format, id prefix,
 *   folders and field keys of the kinds native capture writes)
 * - src/domain/mergePolicy.generated.ts (the kind TOML, field `merge`, and settings/*.settings.toml
 *   for a vault file, resolved per kind and per file, for the one merge engine; Swift runs it
 *   through JavaScriptCore, scripts/build-merge-bundle.mjs)
 *
 * The TypeScript generated layer has been removed; rules are now loaded at
 * runtime in src/domain/poutineRules.ts.
 */
import fs from 'node:fs'
import { writeGeneratedFile } from './lib/writeIfChanged.mjs'
import path from 'node:path'
import {
  buildGeneratedNavigationDoc,
  buildGeneratedQuickCaptureSwift,
  buildGeneratedQuickCaptureTs,
  buildGeneratedMergePolicyTs,
  buildGeneratedMenuSurfaceOutputs,
  buildGeneratedShortcutOutputs,
  buildGeneratedIosKeyChordsUiTestSwift,
  buildGeneratedIosKeyCommandsSwift,
  buildGeneratedIosMenusTs,
  generatedIosKeyChordsUiTestSwiftPath,
  generatedIosKeyCommandsSwiftPath,
  generatedIosMenusTsPath,
  applyQuickCaptureKindFacts,
  buildGeneratedCaptureRecordSchemasSwift,
  generatedCaptureRecordSchemasSwiftPath,
  generatedMergePolicyTsPath,
  generatedNavigationDocPath,
  generatedQuickCaptureSwiftPath,
  generatedQuickCaptureTsPath,
  loadRulePackage,
  validateRulePackage,
} from './poutine-rules.mjs'

const check = process.argv.includes('--check')
const pkg = loadRulePackage()
validateRulePackage(pkg)
applyQuickCaptureKindFacts(pkg)
const navigationDoc = buildGeneratedNavigationDoc(pkg)
const quickCaptureTs = buildGeneratedQuickCaptureTs(pkg)
const quickCaptureSwift = buildGeneratedQuickCaptureSwift(pkg)
const mergeOutputs = [
  [generatedMergePolicyTsPath, buildGeneratedMergePolicyTs(pkg)],
  [generatedCaptureRecordSchemasSwiftPath, buildGeneratedCaptureRecordSchemasSwift(pkg)],
  ...buildGeneratedMenuSurfaceOutputs(pkg),
  ...buildGeneratedShortcutOutputs(pkg),
  [generatedIosKeyCommandsSwiftPath, buildGeneratedIosKeyCommandsSwift(pkg)],
  [generatedIosKeyChordsUiTestSwiftPath, buildGeneratedIosKeyChordsUiTestSwift(pkg)],
  [generatedIosMenusTsPath, buildGeneratedIosMenusTs(pkg)],
]

if (check) {
  const existingNavigationDoc = fs.existsSync(generatedNavigationDocPath) ? fs.readFileSync(generatedNavigationDocPath, 'utf8') : ''
  if (existingNavigationDoc !== navigationDoc) {
    throw new Error(`${path.relative(process.cwd(), generatedNavigationDocPath)} is out of date (RULE-2: generated code is never hand-edited). Run npm run rules:generate.`)
  }
  const existingQuickCaptureTs = fs.existsSync(generatedQuickCaptureTsPath) ? fs.readFileSync(generatedQuickCaptureTsPath, 'utf8') : ''
  if (existingQuickCaptureTs !== quickCaptureTs) {
    throw new Error(`${path.relative(process.cwd(), generatedQuickCaptureTsPath)} is out of date (RULE-2: generated code is never hand-edited). Run npm run rules:generate.`)
  }
  const existingQuickCaptureSwift = fs.existsSync(generatedQuickCaptureSwiftPath) ? fs.readFileSync(generatedQuickCaptureSwiftPath, 'utf8') : ''
  if (existingQuickCaptureSwift !== quickCaptureSwift) {
    throw new Error(`${path.relative(process.cwd(), generatedQuickCaptureSwiftPath)} is out of date (RULE-2: generated code is never hand-edited). Run npm run rules:generate.`)
  }
  for (const [outputPath, content] of mergeOutputs) {
    const existing = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : ''
    if (existing !== content) throw new Error(`${path.relative(process.cwd(), outputPath)} is out of date (RULE-2: generated code is never hand-edited). Run npm run rules:generate.`)
  }
  console.log('Generated Poutine rules artifacts are up to date.')
} else {
  writeGeneratedFile(generatedNavigationDocPath, navigationDoc)
  writeGeneratedFile(generatedQuickCaptureTsPath, quickCaptureTs)
  writeGeneratedFile(generatedQuickCaptureSwiftPath, quickCaptureSwift)
  for (const [outputPath, content] of mergeOutputs) writeGeneratedFile(outputPath, content)
}
