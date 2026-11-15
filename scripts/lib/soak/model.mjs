import { splitLines } from '../splitLines.mjs'
import { pushToMapList } from '../../../src/domain/mapList.ts'
// The soak's model of what every peer must hold after a quiesce, and the pure checks
// that compare a converged vault against it.
//
// Ownership keeps "no data loss" exact without re-implementing the merge:
// - owned objects (task/note files a peer created) are only ever written by their
//   owner, so after convergence every peer must hold byte-for-byte the owner's last
//   acknowledged save (or no file, after an acknowledged delete — no resurrection);
// - hot objects (the seeded demo tasks) are edited by every peer, each on its OWN
//   field — concurrent edits of different fields must merge with no conflict, and each
//   field must end at its owner's last acknowledged value — plus one CONTENDED field
//   (`sequence`) that everyone writes: those are the only conflicts the soak expects,
//   and the surviving value must be one somebody actually wrote;
// - captures (desktop quick entries, iPhone and Watch captures) carry a unique token
//   that must end up in exactly one tracked file on every peer.

export const CONTENDED_FIELD = 'sequence'
/** Per-peer hot-object fields, by peer index (a 4th+ peer edits no hot fields). */
export const HOT_FIELDS = ['name', 'sourceQuoteText', 'recurrence']
/** Tracked paths the sync engine itself manages. */
export const SYNC_MANAGED_PATHS = new Set(['sync-resolutions.json', '.gitignore'])
export const SYNC_MANAGED_PREFIXES = ['settings/']

const FIELD_LINE = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\S.*|)$/u

/** Top-level `key = value` fields of a TOML object or a Markdown note's `+++` front matter. */
export function topLevelFields(content) {
  const fields = {}
  if (typeof content !== 'string') return fields
  const lines = splitLines(content)
  let index = 0
  let fenced = false
  if (lines[0] === '+++') { fenced = true; index = 1 }
  for (; index < lines.length; index += 1) {
    const line = lines[index]
    if (fenced && line === '+++') break
    if (/^\s*\[/u.test(line)) break
    const match = FIELD_LINE.exec(line)
    if (match) fields[match[1]] = match[2].trim()
  }
  return fields
}

export function tomlString(value) {
  return `"${String(value).replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`
}

/** Replace (or add) one top-level field; the rest of the file is left byte-identical. */
export function setTopLevelField(content, field, rendered) {
  const lines = splitLines(content)
  const fenced = lines[0] === '+++'
  const end = fenced ? lines.indexOf('+++', 1) : lines.findIndex((line) => /^\s*\[/u.test(line))
  const limit = end < 0 ? lines.length : end
  for (let index = fenced ? 1 : 0; index < limit; index += 1) {
    const match = FIELD_LINE.exec(lines[index])
    if (match && match[1] === field) {
      lines[index] = `${field} = ${rendered}`
      return lines.join('\n')
    }
  }
  const insertAt = end < 0 ? (lines.at(-1) === '' ? lines.length - 1 : lines.length) : end
  lines.splice(insertAt, 0, `${field} = ${rendered}`)
  return lines.join('\n')
}

export function renderTask({ id, name, status = 'open', urgent = false, at }) {
  return [
    'format = "poutine.task.v1"',
    `id = ${tomlString(id)}`,
    `createdAt = ${at}`,
    `updatedAt = ${at}`,
    'pinned = false',
    'archived = false',
    `name = ${tomlString(name)}`,
    'sequence = 0',
    `status = ${tomlString(status)}`,
    'assignees = []',
    `urgent = ${urgent}`,
    'projectId = "project_demo_launch"',
    'sourceQuoteText = ""',
    'recurrence = ""',
    '',
  ].join('\n')
}

export function renderNote({ id, title, lines, at }) {
  return [
    '+++',
    'format = "poutine.note.v1"',
    `id = ${tomlString(id)}`,
    `createdAt = ${at}`,
    `updatedAt = ${at}`,
    'pinned = false',
    'archived = false',
    'sequence = 0',
    'people = []',
    'projectId = "project_demo_garden"',
    'sourceQuoteText = ""',
    '+++',
    `# ${title}`,
    '',
    ...lines,
    '',
  ].join('\n')
}

export class SoakLedger {
  constructor({ seedPaths = [], hotPaths = [], peers = [] } = {}) {
    this.seedPaths = new Set(seedPaths)
    this.owned = new Map()
    this.hot = new Map()
    this.captures = new Map()
    this.peers = peers
    for (const path of hotPaths) this.hot.set(path, new Map())
    this.acked = 0
  }

  hotFieldFor(peerIndex) { return HOT_FIELDS[peerIndex] ?? null }

  /** An acknowledged save of an owned file (content null = deleted). */
  ackOwned(path, owner, content) {
    // Deleting a captured object is the user's call: its capture is no longer expected.
    if (content === null) for (const [token, capture] of this.captures) if (capture.path === path) this.captures.delete(token)
    const entry = this.owned.get(path) ?? { owner, writes: 0 }
    entry.expected = content
    entry.writes += 1
    this.owned.set(path, entry)
    this.acked += 1
  }

  ownedBy(owner, { alive = true } = {}) {
    return [...this.owned.entries()].filter(([, entry]) => entry.owner === owner && (!alive || entry.expected !== null)).map(([path]) => path)
  }

  /** An acknowledged write of `field` on a hot object (`value` is the rendered TOML value). */
  ackHot(path, field, owner, value) {
    const fields = this.hot.get(path)
    const entry = fields.get(field) ?? { owners: new Set(), acked: new Set(), last: null }
    entry.owners.add(owner)
    entry.acked.add(value)
    entry.last = value
    fields.set(field, entry)
    this.acked += 1
  }

  ackCapture(token, source, detail = {}) {
    this.captures.set(token, { source, ...detail })
    this.acked += 1
  }

  summary() {
    return {
      acknowledgedWrites: this.acked,
      ownedFiles: this.owned.size,
      liveOwnedFiles: [...this.owned.values()].filter((entry) => entry.expected !== null).length,
      deletedOwnedFiles: [...this.owned.values()].filter((entry) => entry.expected === null).length,
      hotObjects: this.hot.size,
      captures: this.captures.size,
    }
  }
}

const CONFLICT_MARKER = /^(?:<{7}|>{7}) |^={7}$/mu

/**
 * Check one converged vault (every peer already agrees on the tree) against the model.
 * `files`: Map path → content of every tracked file. `seedFiles`: Map of the seed
 * vault's contents. `conflictInboxes`: { peerId: ConflictInboxEntry[] }.
 * Returns findings: { check, path?, detail }.
 */
export function checkConvergedVault({ ledger, files, seedFiles = new Map(), conflictInboxes = {} }) {
  const findings = []
  const add = (check, path, detail) => findings.push({ check, path, detail })
  const known = new Set()

  // 1. Owned objects: the owner's last acknowledged save, byte for byte; deletes stay deleted.
  for (const [path, entry] of ledger.owned) {
    known.add(path)
    const actual = files.get(path)
    if (entry.expected === null) {
      if (actual !== undefined) add('no-resurrection', path, `deleted by ${entry.owner} but present again`)
    } else if (actual === undefined) {
      add('no-data-loss', path, `${entry.owner}'s acknowledged save (write #${entry.writes}) is missing`)
    } else if (actual !== entry.expected) {
      add('no-data-loss', path, `content differs from ${entry.owner}'s last acknowledged save (write #${entry.writes})`)
    }
  }

  // 2. Hot objects: every field at its owner's last acknowledged value; the contended one
  //    at a value someone wrote (or the seed's).
  for (const [path, fields] of ledger.hot) {
    known.add(path)
    const actual = files.get(path)
    if (actual === undefined) { add('no-data-loss', path, 'hot object is missing'); continue }
    const actualFields = topLevelFields(actual)
    const seedFields = topLevelFields(seedFiles.get(path))
    for (const [field, entry] of fields) {
      const value = actualFields[field]
      if (field === CONTENDED_FIELD) {
        if (!entry.acked.has(value) && value !== seedFields[field]) add('no-data-loss', path, `${field} = ${value} was never written by anyone`)
      } else if (value !== entry.last) {
        add('no-data-loss', path, `${field} = ${value}, expected ${[...entry.owners].join('/')}'s last acknowledged ${entry.last}`)
      }
    }
  }

  // 3. Captures: each token in exactly one tracked file.
  for (const [token, capture] of ledger.captures) {
    const holders = [...files.entries()].filter(([path, content]) => !SYNC_MANAGED_PATHS.has(path) && content.includes(token)).map(([path]) => path)
    for (const path of holders) known.add(path)
    if (holders.length === 0) add('no-data-loss', null, `${capture.source} capture ${token} is on no peer`)
    else if (holders.length > 1) add('no-duplicates', holders.join(', '), `${capture.source} capture ${token} landed ${holders.length} times`)
  }

  // 4. Leaks: conflict copies / markers in the tree, unexpected files, duplicate ids.
  const ids = new Map()
  for (const [path, content] of files) {
    if (/_conflict_/u.test(path)) add('no-conflict-leak', path, 'conflict copy committed into the vault')
    if (CONFLICT_MARKER.test(content)) add('no-conflict-leak', path, 'git conflict markers in a tracked file')
    const isKnown = known.has(path) || ledger.seedPaths.has(path) || SYNC_MANAGED_PATHS.has(path) || SYNC_MANAGED_PREFIXES.some((prefix) => path.startsWith(prefix))
    if (!isKnown) add('no-conflict-leak', path, 'unexpected tracked file (not seeded, written or captured by anyone)')
    const id = topLevelFields(content).id
    if (id) pushToMapList(ids, id, path)
  }
  for (const [id, paths] of ids) if (paths.length > 1) add('no-duplicates', paths.join(', '), `object id ${id} is in ${paths.length} files`)

  // 5. Conflict inbox: only the contended field of hot objects may conflict.
  for (const [peer, entries] of Object.entries(conflictInboxes)) {
    for (const entry of entries ?? []) {
      const pending = entry.pendingFields ?? []
      const allowed = ledger.hot.has(entry.objectPath) && pending.length > 0 && pending.every((field) => field === CONTENDED_FIELD)
      if (!allowed) add('no-conflict-leak', entry.objectPath, `${peer}: unexpected conflict (${pending.join(', ') || 'whole file'}) from ${entry.device}`)
    }
  }
  return findings
}
