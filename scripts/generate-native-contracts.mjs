#!/usr/bin/env node
/**
 * Single source of truth for the JS <-> native contracts:
 * shared/contracts/native/plugins/*.json (every Capacitor plugin in
 * ios/PoutinePlugins) and shared/contracts/native/lan-sync-helper.json (the
 * Mac LAN helper stdio protocol).
 *
 * Writes TS types (src/platform/nativeContracts.generated.ts), Swift Codable
 * types (PoutineMobileCore NativePluginContracts.generated.swift, the
 * helper's HelperProtocol.generated.swift and PoutineSyncCore's
 * SyncErrorClass.generated.swift), sample fixtures
 * (shared/contracts/native/fixtures/*.json) and the shared byte limits
 * (SharedLimits.generated.swift from shared/contracts/limits.json) and the shared
 * predicates (repo write lock, cloud vault path, agent-run hold expiry, abandoned
 * git lock). `--check`
 * fails when any output is stale or a Swift plugin source drifted from its
 * contract.
 */
import fs from 'node:fs'
import { writeGeneratedFile } from './lib/writeIfChanged.mjs'
import path from 'node:path'
import {
  generateHelperFixtures,
  generateHelperSwift,
  generatePluginFixtures,
  generateSwift,
  generateSpeechReasonCodeSwift,
  generateSyncErrorClassSwift,
  generateTs,
  generatedHelperSwiftPath,
  generatedSpeechHelperSwiftPath,
  generatedSpeechReasonCodeSwiftPath,
  generatedSwiftPath,
  generatedSyncErrorClassSwiftPath,
  generatedTsPath,
  helperFixturesPath,
  loadHelperContract,
  loadPluginContracts,
  loadSpeechHelperContract,
  pluginFixturesDir,
  readRepoFile,
  rejectingFilesOutsideContracts,
  repoRoot,
  scanSwiftPlugin,
  speechHelperContractPath,
  speechHelperFixturesPath,
  stableJson,
} from './native-contracts-lib.mjs'
import { sharedLimitsSwiftPath, sharedLimitsSwiftSource, validateSharedLimits } from './lib/sharedLimitsSwift.mjs'
import { sharedRuleOutputs } from './lib/sharedRules.mjs'

const contracts = loadPluginContracts()
const helper = loadHelperContract()
const speechHelper = loadSpeechHelperContract()

let sharedLimitsSwift
try {
  const limits = JSON.parse(readRepoFile('shared/contracts/limits.json'))
  validateSharedLimits(limits)
  sharedLimitsSwift = sharedLimitsSwiftSource(limits)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}

let ruleOutputs
try {
  ruleOutputs = sharedRuleOutputs(readRepoFile)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}

const outputs = new Map([
  [generatedTsPath, generateTs(contracts, helper, speechHelper)],
  [generatedSwiftPath, generateSwift(contracts)],
  [sharedLimitsSwiftPath, sharedLimitsSwift],
  ...ruleOutputs,
  ...(helper ? [
    [generatedHelperSwiftPath, generateHelperSwift(helper)],
    [helperFixturesPath, stableJson(generateHelperFixtures(helper))],
    ...(helper.errorClasses ? [[generatedSyncErrorClassSwiftPath, generateSyncErrorClassSwift(helper)]] : []),
  ] : []),
  ...(speechHelper ? [
    [generatedSpeechHelperSwiftPath, generateHelperSwift(speechHelper, { prefix: 'SpeechHelper', contractPath: speechHelperContractPath, imports: ['Foundation', 'PoutineSpeechCore'] })],
    [generatedSpeechReasonCodeSwiftPath, generateSpeechReasonCodeSwift(speechHelper)],
    [speechHelperFixturesPath, stableJson(generateHelperFixtures(speechHelper, speechHelperContractPath))],
  ] : []),
  ...contracts.map((contract) => [`${pluginFixturesDir}/${contract.plugin}.json`, stableJson(generatePluginFixtures(contract))]),
])

const pluginSwiftDir = 'ios/PoutinePlugins/Sources/PoutinePlugins'
const pluginSwiftFiles = fs.readdirSync(path.join(repoRoot, pluginSwiftDir)).filter((file) => file.endsWith('.swift'))
  .map((file) => ({ path: `${pluginSwiftDir}/${file}`, source: readRepoFile(`${pluginSwiftDir}/${file}`) }))
const problems = [
  ...contracts.flatMap((contract) => scanSwiftPlugin(contract, readRepoFile(contract.swiftSource))),
  ...rejectingFilesOutsideContracts(contracts, pluginSwiftFiles),
]

if (process.argv.includes('--check')) {
  let ok = true
  for (const [relativePath, expected] of outputs) {
    const absolute = path.join(repoRoot, relativePath)
    const existing = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : ''
    if (existing !== expected) {
      console.error(`${relativePath} is out of date. Run npm run native-contracts:generate.`)
      ok = false
    }
  }
  const expectedFixtures = new Set([...outputs.keys()].filter((file) => file.startsWith(`${pluginFixturesDir}/`)))
  for (const file of fs.readdirSync(path.join(repoRoot, pluginFixturesDir))) {
    const relative = `${pluginFixturesDir}/${file}`
    if (!expectedFixtures.has(relative)) {
      console.error(`${relative} has no contract. Delete it or add the contract.`)
      ok = false
    }
  }
  for (const problem of problems) console.error(problem)
  if (!ok || problems.length) process.exit(1)
  console.log('native contract generated files are up to date and the Swift plugins match their contracts.')
} else {
  for (const [relativePath, content] of outputs) {
    const absolute = path.join(repoRoot, relativePath)
    writeGeneratedFile(absolute, content, repoRoot)
  }
  for (const problem of problems) console.warn(`warning: ${problem}`)
}
