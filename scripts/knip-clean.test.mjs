import { splitLines } from './lib/splitLines.mjs'
// DEAD-CODE: knip reports no unused file, export, type or duplicate (knip.json has every rule on except
// `unlisted` and `binaries`, which item 21 owns). The commit gate also runs `npm run knip` in its checks piece.
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')

describe('knip', () => {
  it('finds no unused file, export, type or duplicate export name', () => {
    const ran = spawnSync(process.execPath, [resolve(root, 'node_modules/knip/bin/knip.js'), '--no-progress'], { cwd: root, encoding: 'utf8' })
    expect(splitLines(ran.stdout).slice(0, 20).join('\n')).toBe('')
    expect(ran.status).toBe(0)
  })
})
