// FU-DEVICECLASS-BOOT: tests no longer need a `setPlatformDeviceClassReader: () => undefined` stub in their
// platformApi mock (deviceClass.ts no longer registers at import).
// Usage: node <this> [--apply] <test files...>   (the files come from `git grep -l 'setPlatformDeviceClassReader: () => undefined' src`)
import { readFileSync, writeFileSync } from 'node:fs'

const apply = process.argv.includes('--apply')
for (const file of process.argv.slice(2).filter((arg) => !arg.startsWith('--'))) {
  const before = readFileSync(file, 'utf8')
  const after = before
    .replace(/^[ \t]*setPlatformDeviceClassReader: \(\) => undefined,\r?\n/gm, '')
    .replace(/,? ?setPlatformDeviceClassReader: \(\) => undefined/g, '')
  console.log(`${apply ? 'edit' : 'would edit'} ${file}${after === before ? ' (unchanged)' : ''}`)
  if (apply && after !== before) writeFileSync(file, after)
}
