// Write generated files, or with --check fail when one on disk differs (RULE-2: generated
// code is never hand-edited). Shared by the small contract-to-Swift generators.
import fs from 'node:fs'
import { writeIfChanged } from './writeIfChanged.mjs'
import path from 'node:path'

/**
 * @param {string} repoRoot
 * @param {Array<[string, string]>} outputs absolute path and expected content
 * @param {{ check: boolean, command: string, source: string }} options
 */
export function writeOrCheckGenerated(repoRoot, outputs, { check, command, source }) {
  for (const [outputPath, content] of outputs) {
    const relative = path.relative(repoRoot, outputPath)
    if (check) {
      const existing = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : ''
      if (existing !== content) {
        console.error(`${relative} is out of date. Run npm run ${command}.`)
        process.exit(1)
      }
    } else {
      console.log(`${writeIfChanged(outputPath, content) ? 'Wrote' : 'Unchanged'} ${relative} from ${source}`)
    }
  }
  if (check) console.log(`${source} generated files are up to date.`)
}
