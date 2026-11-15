/**
 * Chaos child (electron/vaultDurableWrite.chaos.test.ts): saves vault files in a
 * loop through the production write path until the parent kills it with SIGKILL.
 * Every version is self-describing (chaosFiles.ts), so the parent can tell a
 * complete file from a torn one.
 *
 *   jiti electron/chaos/durableWriteChild.ts <config json>
 *   config: { vaultRoot, files: string[], bytes: number }
 */
import { join } from 'node:path'
import { writeVaultFileDurably } from '../vaultDurableWrite'
import { chaosVersionText } from './chaosFiles'
import { decodeJsonOrThrow, isNumber, isShape, isString, isStringArray } from '../../src/domain/jsonDecode'

type Config = { vaultRoot: string; files: string[]; bytes: number }

const isConfig = isShape<Config>({
  vaultRoot: isString,
  files: isStringArray,
  bytes: isNumber,
})

async function main() {
  const config = decodeJsonOrThrow(process.argv[2] ?? '{}', isConfig)
  for (let version = 1; ; version += 1) {
    for (const file of config.files) {
      const text = chaosVersionText(version, config.bytes)
      const target = join(config.vaultRoot, file)
      await writeVaultFileDurably(target, text, { vaultRoot: config.vaultRoot })
    }
    if (version === 1) process.stdout.write('ready\n')
  }
}

void main()
