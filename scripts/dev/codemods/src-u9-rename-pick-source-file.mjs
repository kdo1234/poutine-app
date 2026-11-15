// SRC-U9 codemod: the bridge method that picks a file for a source is named for what it does,
// not for the removed attachment kind. Dry run by default; --apply writes.
import { readFileSync, writeFileSync } from 'node:fs'

const files = [
  'electron/readOnlyImportRoots.test.ts', 'electron/appIpc.ts', 'electron/trustedIpc.test.ts', 'electron/preload.ts',
  'shared/contracts/native/fixtures/PoutineVault.json', 'shared/contracts/native/plugins/PoutineVault.json',
  'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineVaultPlugin.swift', 'src/platform/capacitorPlatformApi.ts',
  'src/platform/platformApiTypes.ts', 'src/platform/capacitorPlatformApi.test.ts', 'src/platform/appIpcChannels.ts',
  'src/app/orchestrators/sourceOrchestrators.test.ts', 'src/app/orchestrators/sourceOrchestrators.ts',
]
const apply = process.argv.includes('--apply')
for (const file of files) {
  const before = readFileSync(file, 'utf8')
  const after = before
    .replaceAll('pickAttachmentFile', 'pickSourceFile')
    .replaceAll('chooseAttachmentFile', 'chooseSourceFile')
    .replaceAll('pendingPickAttachmentCall', 'pendingPickSourceCall')
    .replaceAll('finishPickAttachment', 'finishPickSource')
  console.log(`${file}: ${before === after ? 'unchanged' : 'changed'}`)
  if (apply && before !== after) writeFileSync(file, after)
}
