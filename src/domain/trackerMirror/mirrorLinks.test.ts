import { describe, expect, it } from 'vitest'
import {
  mirrorTrackerAccountKey,
  parseMirrorLinks,
  parseMirrorRecords,
  serializeMirrorLinks,
  serializeMirrorRecords,
  trackerConnectionId,
  trackerMirrorRecordsRelativePath,
} from './mirrorLinks'
import type { MirrorLink, MirrorRecord } from './mirrorTypes'

const link: MirrorLink = {
  id: 'mirror_abc',
  tracker: 'jira',
  siteUrl: 'https://acme.atlassian.net',
  flavor: 'cloud',
  external: { projectKey: 'ABC', jql: 'labels = poutine' },
  poutineProjectId: 'project_alpha',
  enabled: true,
  statusMap: { 'In Review': 'open' },
  createdAt: '2026-09-01T00:00:00Z',
}

describe('mirror links file', () => {
  it('round-trips links and drops malformed ones', () => {
    const text = serializeMirrorLinks([link])
    expect(parseMirrorLinks(text)).toEqual([link])
    const withJunk = JSON.stringify({ format: 'poutine.tracker-mirror.v1', links: [link, { id: 'bad' }, { ...link, id: 'mirror_x', tracker: 'trello' }] })
    expect(parseMirrorLinks(withJunk)).toEqual([link])
    expect(parseMirrorLinks('{"format":"other","links":[]}')).toEqual([])
    expect(parseMirrorLinks('not json')).toEqual([])
  })

  it('derives one credential id per tracker site', () => {
    expect(trackerConnectionId(link)).toBe('jira-acme_atlassian_net')
    expect(trackerConnectionId({ tracker: 'mock', siteUrl: 'http://127.0.0.1:4010' })).toBe('mock-127_0_0_1_4010')
    expect(trackerConnectionId({ tracker: 'jira', siteUrl: `https://${'x'.repeat(100)}.example` })).toHaveLength(60)
  })

  it('keys a tracker under a path by its whole address: two trackers on one host never share a credential', () => {
    const jira = trackerConnectionId({ tracker: 'jira', siteUrl: 'https://tools.corp.example/jira' })
    const other = trackerConnectionId({ tracker: 'jira', siteUrl: 'https://tools.corp.example/jira-test' })
    expect(jira).toBe('jira-tools_corp_example_jira')
    expect(other).not.toBe(jira)
    expect(trackerConnectionId({ tracker: 'jira', siteUrl: 'https://tools.corp.example/jira/' })).toBe(jira)
    expect(trackerConnectionId({ tracker: 'jira', siteUrl: 'https://tools.corp.example' })).toBe('jira-tools_corp_example')
    // Long addresses stay unique (a hash of the whole address), within the secret-name limit.
    const long = (path: string) => trackerConnectionId({ tracker: 'gitlab', siteUrl: `https://${'g'.repeat(40)}.example/${path}` })
    expect(long('team-a/gitlab')).not.toBe(long('team-b/gitlab'))
    expect(long('team-a/gitlab')).toMatch(/^[a-z0-9_-]{1,60}$/u)
    // Accounts on people are keyed the same way.
    expect(mirrorTrackerAccountKey({ tracker: 'jira', siteUrl: 'https://tools.corp.example/jira' }, '42')).toBe('jira-tools_corp_example_jira:42')
  })

  it('refuses record paths outside the mirror folder', () => {
    expect(trackerMirrorRecordsRelativePath('mirror_abc')).toBe('.poutine/tracker-mirror/records/mirror_abc.json')
    expect(() => trackerMirrorRecordsRelativePath('../etc')).toThrow()
  })
})

describe('mirror records file', () => {
  const records: MirrorRecord[] = [
    { taskId: 'task_b', externalId: '2', base: { urgent: false, title: 'B', assignees: ['email:z@x.io', 'email:a@x.io'] } },
    { taskId: 'task_a', externalId: '1', externalKey: 'ABC-1', remoteUpdated: '2026-09-01T00:00:00Z', base: { title: 'A' }, pending: { title: { conflictId: 'c1', local: 'A1', remote: 'A2' } }, localGone: true },
  ]

  it('serializes deterministically — one record per line, sorted, stable key order', () => {
    const text = serializeMirrorRecords('mirror_abc', records)
    expect(serializeMirrorRecords('mirror_abc', [...records].reverse())).toBe(text)
    expect(text.split('\n').filter((line) => line.startsWith('    {'))).toHaveLength(2)
    expect(text).toContain('"base":{"title":"B","assignees":["email:a@x.io","email:z@x.io"],"urgent":false}')
    expect(parseMirrorRecords(text).map((record) => record.taskId)).toEqual(['task_a', 'task_b'])
    expect(serializeMirrorRecords('mirror_abc', parseMirrorRecords(text))).toBe(text)
  })

  it('throws on text that is not a readable records file instead of reading none', () => {
    const wrongFormat = JSON.stringify({ format: 'other', records: [] })
    const badRecord = serializeMirrorRecords('m', records).replace('"taskId":"task_a"', '"taskId":7')
    for (const text of ['<<<<<<< conflict', wrongFormat, badRecord]) expect(() => parseMirrorRecords(text)).toThrow()
    expect(parseMirrorRecords('')).toEqual([])
  })

  it('rejects a file that lists a task id or a tracker id twice', () => {
    const a: MirrorRecord = { taskId: 'task_a', externalId: '1', base: { title: 'A' } }
    const b: MirrorRecord = { taskId: 'task_b', externalId: '2', base: { title: 'B' } }
    const twiceByTask = serializeMirrorRecords('m', [a, { ...b, taskId: a.taskId }])
    const twiceByExternal = serializeMirrorRecords('m', [a, { ...b, externalId: a.externalId }])
    expect(() => parseMirrorRecords(twiceByTask)).toThrow('task task_a has more than one record')
    expect(() => parseMirrorRecords(twiceByExternal)).toThrow('tracker item 1 has more than one record')
  })
})
