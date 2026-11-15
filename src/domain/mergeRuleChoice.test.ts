import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { fallbackMergePolicy, fileMergePolicies, kindMergePolicies } from './mergePolicy.generated'
import vaultFormat from '../../shared/contracts/vault-format.json' with { type: 'json' }

const pinPath = 'shared/contracts/merge/rule-choice.json'
const { lanProtocolVersion } = vaultFormat
const policyHash = createHash('sha256').update(JSON.stringify({ kindMergePolicies, fileMergePolicies, fallbackMergePolicy })).digest('hex')

/** Two builds with different rules merge the same three texts differently. So a rule change is a choice: install on every device first, or bump `lanProtocolVersion` so they refuse each other. */
it('a merge rule change is a deliberate choice', () => {
  if (process.env.MERGE_RULE_CHOICE_UPDATE === '1') {
    writeFileSync(pinPath, `${JSON.stringify({ policyHash, lanProtocolVersion }, null, 2)}\n`)
    return
  }
  const pin = JSON.parse(readFileSync(pinPath, 'utf8')) as { policyHash: string; lanProtocolVersion: string }
  expect(policyHash, 'A merge rule or scalar default changed. Decide whether lanProtocolVersion changes, then run with MERGE_RULE_CHOICE_UPDATE=1 and add a Snapshot-Change: trailer naming the choice.').toBe(pin.policyHash)
  expect(lanProtocolVersion, 'lanProtocolVersion changed: re-pin with MERGE_RULE_CHOICE_UPDATE=1 and a Snapshot-Change: trailer naming the choice.').toBe(pin.lanProtocolVersion)
})
