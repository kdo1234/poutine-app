#!/usr/bin/env node
// `npm run generated:fix` (RULE-2): runs the generator of every generated check that drifts, in one pass, and
// prints what changed. Exits non-zero only when a generator fails or a check still drifts after its generator ran.
import { generatedChecks } from './check-generated-artifacts.mjs'
import { generatedFixReport, runGeneratedFix } from './lib/regenerateStale.mjs'
import { readFileSync } from 'node:fs'

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const result = await runGeneratedFix({ checks: generatedChecks, scripts })
for (const line of generatedFixReport(result)) console.log(line)
process.exit(result.ok ? 0 : 1)
