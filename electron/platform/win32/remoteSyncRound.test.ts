import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { encodeNative } from './remoteGitCall'
import { runWindowsRemoteSyncRound } from './remoteSyncRound'
import { dispatchGitCall } from './remoteGitCall'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const token = 'super-secret-token'

function fakeExe(): string {
  return `
const fs = require('fs')
function readLine() {
  let buf = ''
  const block = Buffer.alloc(8192)
  while (!buf.includes('\\n')) {
    const n = fs.readSync(0, block, 0, block.length, null)
    if (n <= 0) process.exit(2)
    buf += block.subarray(0, n).toString('utf8')
  }
  const at = buf.indexOf('\\n')
  const line = buf.slice(0, at)
  buf = buf.slice(at + 1)
  return line
}
const start = JSON.parse(readLine())
const leaked = process.argv.some((arg) => arg.includes(${JSON.stringify(token)})) || Object.values(process.env).some((value) => String(value).includes(${JSON.stringify(token)}))
function writeLine(value) {
  fs.writeSync(1, JSON.stringify(value) + '\\n')
}
function finish(status, message, extra) {
  writeLine({ op: 'done', status, message, ...extra })
}
if (leaked || start.remoteToken !== ${JSON.stringify(token)}) {
  finish('error', 'token leaked', { errorCode: 'sync_failed' })
  process.exit(0)
}
writeLine({
  op: 'js',
  id: 1,
  global: 'PoutineVaultIdentity',
  method: 'parseVaultId',
  args: [{ t: 'string', v: 'format: poutine.settings.v1\\nvaultId: vault-a\\n' }],
})
const reply = JSON.parse(readLine())
if (!reply.value || reply.value.v !== 'vault-a') {
  finish('error', 'bad vault id', { errorCode: 'sync_failed' })
  process.exit(0)
}
if (start.command !== 'erase_remote_note_history' || start.objectPath !== 'note/one.md' || start.previewOnly !== true) {
  finish('error', 'erase fields missing', { errorCode: 'sync_failed' })
  process.exit(0)
}
finish('complete', '2 commits would change. Nothing was pushed.', { rewrittenCommits: 2 })
`
}

describe('Windows remote sync round', () => {
  it('asks PoutineGitCore through the pipe and keeps the token out of argv and the environment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'poutine-remote-sync-'))
    dirs.push(root)
    const script = join(root, 'fake-remote.cjs')
    await writeFile(script, fakeExe())
    const result = await runWindowsRemoteSyncRound({
      command: 'erase_remote_note_history',
      repoPath: join(root, 'vault'),
      remoteUrl: 'https://example.test/vault.git',
      remoteToken: token,
      deviceId: 'device-1',
      objectPath: 'note/one.md',
      previewOnly: true,
      file: process.execPath,
      args: [script],
      answer: async (request) => dispatchGitCall(request.global ?? '', request.method ?? '', request.args ?? [], () => encodeNative(undefined)),
    })
    expect(result).toMatchObject({ status: 'complete', message: '2 commits would change. Nothing was pushed.', rewrittenCommits: 2 })
  })

  it('stops before launch when the token has a line break or the executable is missing', async () => {
    const broken = await runWindowsRemoteSyncRound({
      command: 'remote_sync_now',
      repoPath: 'D:\\vault',
      remoteUrl: 'https://example.test/vault.git',
      remoteToken: 'line\nbreak',
      deviceId: 'device-1',
      file: 'missing.exe',
    })
    expect(broken).toMatchObject({ status: 'error', errorCode: 'sync_failed' })
    expect(broken.message).toContain('line break')
    const missing = await runWindowsRemoteSyncRound({
      command: 'remote_sync_now',
      repoPath: 'D:\\vault',
      remoteUrl: 'https://example.test/vault.git',
      deviceId: 'device-1',
      roots: ['D:\\missing-poutine-root'],
    })
    expect(missing.message).toContain('PoutineGitRemote')
  })
})
