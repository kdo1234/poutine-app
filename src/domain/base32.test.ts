import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/person/person-ids.json' with { type: 'json' }
import { base32 } from './base32'
import { emailBornPersonId } from './personEmailBornId'
import { trackerAccountPersonId } from './trackerMirror/mirrorPersonIds'
import { mirrorTaskIdForExternal } from './trackerMirror/mirrorPoutineFields'

const utf8 = (text: string) => new TextEncoder().encode(text)

describe('base32', () => {
  it('matches the RFC 4648 test vectors, lower-case and unpadded', () => {
    const vectors: Array<[string, string]> = [['', ''], ['f', 'my'], ['fo', 'mzxq'], ['foo', 'mzxw6'], ['foob', 'mzxw6yq'], ['fooba', 'mzxw6ytb'], ['foobar', 'mzxw6ytboi']]
    for (const [input, expected] of vectors) expect(base32(utf8(input))).toBe(expected)
  })

  it('keeps the shared person-id contract vectors', () => {
    for (const vector of contract.emailBornIds) {
      expect(emailBornPersonId(vector.email, vector.vaultId)).toBe(vector.id)
    }
  })

  // Pinned before the three hand-written encoders were merged (the tracker
  // copies dropped the trailing partial group; every id slices well before it).
  it('keeps tracker-mirror ids byte-identical', () => {
    expect(trackerAccountPersonId('jira:acct-1', 'vault_a')).toBe('person_t_oqq3lpx6wlmjzdng')
    expect(trackerAccountPersonId('asana:42')).toBe('person_t_4w7clg5vgtmmorvm')
    expect(mirrorTaskIdForExternal({ tracker: 'jira', siteUrl: 'https://example.atlassian.net/' }, '10001')).toBe('task_mewvoqh5k47xggxxtb4q4')
    expect(mirrorTaskIdForExternal({ tracker: 'asana', siteUrl: 'not a url' }, 'x')).toBe('task_m6uoy4hcmoaiwhqp3x4ri')
    expect(emailBornPersonId('Alex@Example.com', 'vault_a')).toBe('person_e_zexouzwjthuslbg2')
  })
})
