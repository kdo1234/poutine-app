import { splitLines } from '../lib/splitLines.mjs'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { describeOnOs } from '../../src/test/skipPolicy.ts'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const here = import.meta.dirname
const script = readFileSync(join(here, 'setup.sh'), 'utf8')
const pin = (name) => new RegExp(`^${name}=(\\S+)$`, 'mu').exec(script)?.[1]
const temp = useTempDirs('poutine-linux-setup-')

it('pins the Node version package.json asks for', () => {
  const { engines } = JSON.parse(readFileSync(join(here, '../../package.json'), 'utf8'))
  expect(pin('NODE_VERSION')).toBe(engines.node)
})

it('gives every pinned download a full SHA-256', () => {
  const sums = [...script.matchAll(/^(\w+)_SHA256=(.*)$/gmu)]
  expect(sums.map(([, name]) => name)).toEqual(['NODE', 'SWIFT', 'SWIFTLINT', 'UV', 'LIBXML2', 'LIBICU'])
  expect(sums.filter(([, , sum]) => !/^[0-9a-f]{64}$/u.test(sum))).toEqual([])
})

it('never runs a command as root', () => {
  expect(splitLines(script).filter((line) => /^\s*(?:sudo|pkexec|su)\s/u.test(line))).toEqual([])
})

describeOnOs(['linux'], 'the setup script is for Linux')('setup.sh', () => {
  it('refuses a download that does not match its hash, and installs nothing from it', () => {
    const bin = temp.make('bin')
    const tools = temp.make('tools')
    // A curl that "downloads" the wrong bytes to whatever -o names.
    writeFileSync(join(bin, 'curl'), '#!/bin/sh\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && printf tampered > "$2"; shift; done\n')
    chmodSync(join(bin, 'curl'), 0o755)
    const run = spawnSync('/usr/bin/bash', [join(here, 'setup.sh'), '--tools-only'], {
      encoding: 'utf8', timeout: 60_000, env: { HOME: process.env.HOME, PATH: `${bin}:/usr/bin:/bin`, POUTINE_TOOLS_DIR: tools },
    })
    expect(run.stderr).toContain('does not match its pinned SHA-256')
    expect(run.status).toBe(1)
    expect(readdirSync(tools).sort()).toEqual(['bin', 'downloads'])
    expect(existsSync(join(tools, 'env.sh'))).toBe(false)
  }, 70_000)
})
