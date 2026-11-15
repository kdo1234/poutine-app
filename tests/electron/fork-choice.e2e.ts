import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { gitText } from '../gitText'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from './electronHarness'

// FORK-CHOICE: a paired peer's head that forks from the head a conflict with it
// holds pending is a question in the notice tray, answered through the Mac helper. The vault holds
// that state as a sync leaves it: the parked head P under the peer's pending ref with its clean
// output in the working tree (held by pending-merge-files.json), the peer's forked head H under the
// question's ref, and the question. "Use <peer>'s" drops P from the conflict (kept under a ref);
// "Keep Held Changes" keeps it pending, and the kept question offers Ask Again.
const peer = 'peer_b'
const peerName = 'Travel iPad'
const owned = 'fork-e2e/parked.txt'
const rolledBack = 'fork-e2e/after-rollback.txt'
const ownedBytes = 'only in the parked head\n'
const pendingRef = `refs/poutine/pending-remotes/${peer}/main`
const incomingRef = `refs/poutine/unrelated-history/${peer}`
const sidecar = (vault: string, name: string) => join(vault, '.poutine/sync', name)

const git = (vault: string, args: string[], env: Record<string, string> = {}) => gitText(vault, args, env)
const gitHasHead = (vault: string) => {
  try { git(vault, ['rev-parse', '--verify', 'HEAD']); return true } catch { return false }
}

/** A commit on `parent` that adds `path` with `contents`, written without touching the working tree or the index. */
function commitAdding(vault: string, parent: string, path: string, contents: string, message: string) {
  const index = join(vault, '.git', 'fork-choice-e2e.index')
  const env = { GIT_INDEX_FILE: index }
  git(vault, ['read-tree', parent], env)
  const blob = git(vault, ['hash-object', '-w', writeTemp(vault, contents)])
  git(vault, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], env)
  const tree = git(vault, ['write-tree'], env)
  const identity = { GIT_AUTHOR_NAME: peerName, GIT_AUTHOR_EMAIL: 'peer@example.invalid', GIT_COMMITTER_NAME: peerName, GIT_COMMITTER_EMAIL: 'peer@example.invalid' }
  return git(vault, ['commit-tree', tree, '-p', parent, '-m', message], identity)
}

function writeTemp(vault: string, contents: string) {
  const file = join(vault, '.git', 'fork-choice-e2e.blob')
  writeFileSync(file, contents)
  return file
}

/** Launches the seeded vault once (its first snapshot commit is main), then writes the forked-question state. */
async function vaultWithAForkedQuestion() {
  const first = await launchPoutine({ vault: 'seeded' })
  const vault = first.vaultPath!
  await expect.poll(() => existsSync(join(vault, '.git')) && gitHasHead(vault), { timeout: 60_000 }).toBe(true)
  await first.close()
  // A device that holds a question has paired, so it has a sync identity; the app only starts the
  // helper for one (nothing else names the device: `bootNativeLanSync`, `lanSyncConfigure`).
  const settingsPath = join(first.root, 'profile', 'userData', 'settings.json')
  writeFileSync(settingsPath, `${JSON.stringify({ ...JSON.parse(readFileSync(settingsPath, 'utf8')), bluetoothDeviceIdentity: { deviceId: 'mac_e2e', deviceName: 'E2E Mac' } }, null, 2)}\n`)
  expect(git(vault, ['symbolic-ref', '--short', 'HEAD'])).toBe('main')
  const base = git(vault, ['rev-parse', 'main'])
  const parked = commitAdding(vault, base, owned, ownedBytes, 'peer edit the conflict holds')
  const forked = commitAdding(vault, base, rolledBack, 'after the rollback\n', 'peer edit after its rollback')
  git(vault, ['update-ref', pendingRef, parked])
  git(vault, ['update-ref', incomingRef, forked])
  // The conflicted merge's clean output: the parked head's new file, held for the merge.
  mkdirSync(join(vault, 'fork-e2e'), { recursive: true })
  writeFileSync(join(vault, owned), ownedBytes)
  mkdirSync(join(vault, '.poutine/sync'), { recursive: true })
  writeFileSync(sidecar(vault, 'pending-merge-files.json'), `${JSON.stringify({ [owned]: createHash('sha256').update(ownedBytes).digest('hex') })}\n`)
  const side = (files: string[]) => ({ commits: 1, fileCount: files.length, files })
  const question = {
    id: peer, device: peer, deviceName: peerName, localHead: parked, incomingHead: forked, incomingRoots: [], cause: 'forked',
    askedAt: '2026-11-01T00:00:00Z', declined: false, localSide: side([owned]), incomingSide: side([rolledBack]),
  }
  writeFileSync(sidecar(vault, 'unrelated-histories.json'), `${JSON.stringify({ questions: [question] }, null, 2)}\n`)
  return { root: first.root, vault, parked, forked }
}

const refs = (vault: string, prefix: string) => git(vault, ['for-each-ref', '--format=%(objectname)', prefix]).split('\n').filter(Boolean)
const questions = (vault: string): Array<{ declined: boolean }> =>
  existsSync(sidecar(vault, 'unrelated-histories.json')) ? JSON.parse(readFileSync(sidecar(vault, 'unrelated-histories.json'), 'utf8')).questions : []

async function forkNotice(app: PoutineApp, role: 'alert' | 'status', text: string) {
  const notice = app.page.getByRole(role).filter({ hasText: text })
  await expect(notice).toBeVisible({ timeout: 30_000 })
  return notice
}

test("Use the peer's: the parked head leaves the conflict under a kept ref and its output leaves the working tree", async () => {
  const { root, vault, parked } = await vaultWithAForkedQuestion()
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const notice = await forkNotice(app, 'alert', 'rolled back or rewritten')
    await expect(notice).toContainText(`Held here: 1 change to 1 file: ${owned}`)
    await notice.getByRole('button', { name: `Use ${peerName}'s` }).click()

    await expect.poll(() => refs(vault, pendingRef), { timeout: 30_000 }).toEqual([])
    expect(refs(vault, 'refs/poutine/kept-history/')).toEqual([parked])
    expect(refs(vault, incomingRef)).toEqual([])
    expect(existsSync(join(vault, owned))).toBe(false)
    expect(questions(vault)).toEqual([])
    for (const name of ['pending-merge-files.json', 'fork-take-pending.json']) expect(existsSync(sidecar(vault, name)), name).toBe(false)
    await expect(app.page.getByRole('alert').filter({ hasText: 'rolled back or rewritten' })).toHaveCount(0)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

test('Keep Held Changes: the parked head stays pending, and the kept question can be asked again', async () => {
  const { root, vault, parked, forked } = await vaultWithAForkedQuestion()
  const app = await launchPoutine({ vault: 'seeded', root })
  try {
    const notice = await forkNotice(app, 'alert', 'rolled back or rewritten')
    await notice.getByRole('button', { name: 'Keep Held Changes' }).click()

    await expect.poll(() => questions(vault).map((question) => question.declined), { timeout: 30_000 }).toEqual([true])
    expect(refs(vault, pendingRef)).toEqual([parked])
    expect(refs(vault, 'refs/poutine/kept-history/')).toEqual([forked])
    expect(refs(vault, incomingRef)).toEqual([])
    expect(readFileSync(join(vault, owned), 'utf8')).toBe(ownedBytes)

    // No sync runs here and no peer is reachable: Ask Again shows from the answer alone.
    const kept = app.page.getByRole('status').filter({ hasText: 'You kept the changes held here' })
    await expect(kept).toBeVisible({ timeout: 5_000 })
    await kept.getByRole('button', { name: 'Ask Again' }).click()
    await expect.poll(() => questions(vault), { timeout: 30_000 }).toEqual([])
    expect(refs(vault, pendingRef)).toEqual([parked])
    await expect(app.page.getByRole('status').filter({ hasText: 'You kept the changes held here' })).toHaveCount(0)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
