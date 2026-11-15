#!/usr/bin/env node
// Validates a JSON array of VizSpec-shaped objects (read from stdin) against
// `src/learn/viz/spec.ts` — the single executable contract for the viz spec
// shape (design doc §3). Used by:
//   - python/learn/test_lab.py (pytest shells out to this per lab.py spec)
//   - the pack build (another lane), for concept.md `[viz]` blocks
//
// Exit code 0 and prints nothing on success. On failure, prints one line per
// invalid spec (index + errors) and exits 1.
//
// Usage: node scripts/learn-validate-viz-spec.mjs < specs.json

import { validateVizSpec } from '../src/learn/viz/spec.ts'

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const raw = await readStdin()
  let specs
  try {
    specs = JSON.parse(raw)
  } catch (err) {
    console.error(`invalid JSON on stdin: ${err.message}`)
    process.exit(1)
  }
  if (!Array.isArray(specs)) {
    console.error('expected a JSON array of specs')
    process.exit(1)
  }

  let failed = false
  specs.forEach((spec, i) => {
    const errors = validateVizSpec(spec)
    if (errors.length > 0) {
      failed = true
      console.error(`spec[${i}]: ${errors.join('; ')}`)
    }
  })

  process.exit(failed ? 1 : 0)
}

await main()
