/**
 * The Linux half of the full-disk and read-only-volume chaos test (vaultDurableWrite.chaos.test.ts).
 * Run inside `unshare -rm`, where this user may mount a 4 MB tmpfs that only this process tree sees.
 * argv[2] is an empty folder to mount on. The last stdout line is the JSON of what happened.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errnoCode, errorMessage } from '../../src/domain/errors.ts'
import { ensurePrivateDirectory, removePathSync } from '../atomicWrite'
import { runProcessSync } from '../processSupervisor'
import { chaosCompleteVersion as completeVersion, chaosVersionText } from '../chaos/chaosFiles'
import { writeVaultFileDurably } from '../vaultDurableWrite'

const mount = process.argv[2] ?? ''
const command = (file: string, ...args: string[]) => runProcessSync(file, args).status

async function refusal(write: Promise<unknown>) {
  try {
    await write
    return 'saved'
  } catch (error) {
    return errnoCode(error) ?? errorMessage(error)
  }
}

async function main() {
  if (command('/usr/bin/mount', '-t', 'tmpfs', '-o', 'size=4m', 'tmpfs', mount) !== 0) throw new Error('could not mount the tmpfs')
  const root = join(mount, 'vault')
  ensurePrivateDirectory(join(root, 'note'))
  const target = join(root, 'note/a.md')
  const temps = () => readdirSync(join(root, 'note')).filter((name) => name !== 'a.md')
  const version = () => completeVersion(readFileSync(target, 'utf8'))
  await writeVaultFileDurably(target, chaosVersionText(1, 256 * 1024), { vaultRoot: root })

  const filler = join(mount, 'filler')
  command('/usr/bin/dd', 'if=/dev/zero', `of=${filler}`, 'bs=64k')
  const v2 = chaosVersionText(2, 512 * 1024)
  const full = { refused: await refusal(writeVaultFileDurably(target, v2, { vaultRoot: root })), version: version(), temps: temps() }
  removePathSync(filler)
  await writeVaultFileDurably(target, v2, { vaultRoot: root })
  const freed = { version: version() }

  const remount = (mode: 'ro' | 'rw') => command('/usr/bin/mount', '-o', `remount,${mode},size=4m`, 'tmpfs', mount)
  if (remount('ro') !== 0) throw new Error('could not remount read-only')
  const readOnly = { refused: await refusal(writeVaultFileDurably(target, chaosVersionText(3, 1000), { vaultRoot: root })), version: version() }
  if (remount('rw') !== 0) throw new Error('could not remount writable')
  await writeVaultFileDurably(target, chaosVersionText(3, 1000), { vaultRoot: root })
  process.stdout.write(`${JSON.stringify({ full, freed, readOnly, writable: { version: version(), temps: temps() } })}\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${errorMessage(error)}\n`)
  process.exitCode = 1
})
