// One-shot: scripts that compared argv[1] with the module URL exit 0 through a
// symlink, because Node runs the real path. import.meta.main stays true. Run once from the repo.
import { readFileSync, writeFileSync } from 'node:fs'

const files = [
  'scripts/chaos-campaign.mjs',
  'scripts/dev-server-manager.mjs',
  'scripts/gitlab-live-test.mjs',
  'scripts/hang-watchdog.mjs',
  'scripts/ios-smoke.mjs',
  'scripts/mirror-probe.mjs',
  'scripts/mobile-simulator-ui-test.mjs',
  'scripts/mutation-test.mjs',
  'scripts/native-nightly.mjs',
  'scripts/sync-soak.mjs',
]
// Built from pieces so this file does not itself contain the direct-run comparison.
const argv = 'process' + '.argv[1]'
const meta = 'import' + '.meta.url'
const condition = new RegExp(
  `if \\(${argv}(?: === fileURLToPath\\(${meta}\\)| && ${meta} === pathToFileURL\\(${argv}\\)\\.href| && resolve\\(${argv}\\) === fileURLToPath\\(${meta}\\))\\)`,
  'g',
)
let changed = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  if (!condition.test(text)) {
    condition.lastIndex = 0
    if (!text.includes('if (import.meta.main)')) throw new Error(`no direct-run condition in ${file}`)
    console.log(`${file} already uses import.meta.main`)
    continue
  }
  condition.lastIndex = 0
  const next = text.replace(condition, 'if (import.meta.main)')
  condition.lastIndex = 0
  if (next.split('if (import.meta.main)').length - 1 < 1) throw new Error(`replacement missed ${file}`)
  writeFileSync(file, next)
  changed += 1
  console.log(file)
}
console.log(`updated ${changed}`)
