#!/usr/bin/env node
// Writes public/THIRD_PARTY_NOTICES.txt (gitignored build output), the file the Mac and iOS apps ship and
// Settings -> Acknowledgements shows. The content and its rules are in scripts/lib/thirdPartyNotices.mjs.
//   node --import ./scripts/lib/tsImportHooks.mjs scripts/generate-third-party-notices.mjs [--out FILE] [--root DIR]
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileAtomicSync } from '../electron/atomicWrite.ts'
import { onDeviceModelCatalog } from '../src/domain/onDeviceModels.ts'
import { componentRegistry } from '../electron/components/componentRegistry.ts'
import { runWithTimeout } from './lib/runWithTimeout.mjs'
import { noticeModel, onDemandRows, renderNotices, swiftPackagesWithoutText, swiftResolveDirs } from './lib/thirdPartyNotices.mjs'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const root = resolve(option('--root') ?? repo)
const out = resolve(option('--out') ?? join(root, 'public/THIRD_PARTY_NOTICES.txt'))

for (const dir of swiftResolveDirs(root)) await runWithTimeout('swift', ['package', '--package-path', dir, 'resolve'], { timeoutMs: 10 * 60_000, label: 'swift package resolve' })
const unresolved = swiftPackagesWithoutText(root)
if (unresolved.length) {
  console.error(`third-party notices: no licence text for Swift packages: ${unresolved.join(', ')}. Resolve their SwiftPM checkouts first.`)
  process.exit(1)
}
const text = renderNotices(noticeModel(root, onDemandRows(componentRegistry, onDeviceModelCatalog())))
writeFileAtomicSync(out, text)
console.log(`wrote ${out} (${Math.round(text.length / 1024)} KB)`)
