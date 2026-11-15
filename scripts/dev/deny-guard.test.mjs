import { describe, expect, it } from 'vitest'
import { denyReason, shellDenyReason } from './deny-guard.mjs'

describe('deny guard: vitest with no file arguments', () => {
  it.each([
    'npx vitest run',
    'cd /x && npx vitest run',
    'npx vitest run --reporter dot',
    'node node_modules/vitest/vitest.mjs run',
    'FOO=1 npx vitest run --config vitest.config.ts 2>&1 | tail -5',
    'vitest',
    'false && T="a b"; npx vitest run $T',
    'npx vitest run ${T}',
    'npx vitest run $(git diff --name-only)',
    'npx vitest run `echo a`',
    'npx vitest run --reporter dot "$T"',
  ])('refuses %s and names the gate rule', (cmd) => {
    expect(shellDenyReason(cmd)).toMatch(/gate rule/)
  })

  it.each([
    'npx vitest run src/a.test.ts',
    'npx vitest run --reporter dot scripts/lib/x.test.mjs scripts/y.test.mjs',
    'npx vitest run src/a.test.ts $EXTRA',
    'npx vitest run -t name src/a.test.ts',
    'npx vitest related src/a.ts',
    'npx vitest run --changed',
    'echo "npx vitest run"',
    'ls vitest.config.ts',
  ])('allows %s', (cmd) => {
    expect(shellDenyReason(cmd)).toBeNull()
  })

  it('reaches the guard through a tool event', () => {
    expect(denyReason({ tool_input: { command: 'npx vitest run' } })).toMatch(/gate rule/)
  })
})

describe('deny guard: the commit hook gate', () => {
  const skip = ['--no', 'verify'].join('-')
  it.each([
    `git commit ${skip} -m x`,
    `git commit -m x ${skip}`,
    `git push ${skip} origin fix/review-findings`,
    `git commit ${skip} --trailer "Gate-Bypass:" -m x`,
    `git commit ${skip} --trailer "Reviewed-By: me" -m x`,
    `git merge ${skip} --trailer "Gate-Bypass: yes" side`,
    'git commit -n -m x',
    'git commit -an -m x',
    `echo ok && git commit ${skip} -m x`,
  ])('refuses %s', (cmd) => {
    expect(shellDenyReason(cmd)).toMatch(/never bypass a hook/)
  })

  it.each([
    `git commit ${skip} --trailer "Gate-Bypass: maintainer: skip the Swift and simulator steps, verify by review" -m x`,
    `cd /repo && git commit -q ${skip} -F msg.txt --trailer "Gate-Bypass: do it"`,
    'git commit -m x',
  ])('allows %s', (cmd) => {
    expect(shellDenyReason(cmd)).toBeNull()
  })
})
