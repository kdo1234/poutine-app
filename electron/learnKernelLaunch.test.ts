import { describe, expect, it } from 'vitest'
import { learnKernelDirectLaunch, learnKernelLaunch, learnKernelLimits, learnKernelStopMessage } from './learnKernelLaunch'

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

describe('learn kernel launch (SEC-3)', () => {
  const spec = learnKernelLaunch({
    helper: '/app/PoutineSandboxHelper',
    pythonDir: '/rt',
    python: '/rt/bin/python3',
    kernelDir: '/sandbox',
    learnDir: '/learn',
    scratchDir: '/scratch/run',
  })

  it('runs CPython through the helper on the no-network profile', () => {
    expect(spec.file).toBe('/app/PoutineSandboxHelper')
    expect(spec.env).toEqual({})
    expect(spec.args).not.toContain('--local-port')
    expect(spec.args).not.toContain('--work-dir')
    expect(spec.args.slice(-3)).toEqual(['/rt/bin/python3', '-m', 'poutine_learn_kernel'])
    const readOnly = spec.args.flatMap((arg, index) => spec.args[index - 1] === '--read-only' ? [arg] : [])
    expect(readOnly).toEqual(['/sandbox', '/learn'])
    const env = spec.args.flatMap((arg, index) => spec.args[index - 1] === '--env' ? [arg] : [])
    expect(env).toContain('POUTINE_LEARN_DIR=/learn')
    expect(env).toContain('POUTINE_LEARN_SCRATCH=/scratch/run')
    expect(env.join('\n')).not.toMatch(/PROXY|POUTINE_BRIDGE/u)
  })

  it('can start the pinned CPython directly, with no helper argv', () => {
    const direct = learnKernelDirectLaunch({
      python: 'C:\\Python\\python.exe',
      kernelDir: 'C:\\sandbox',
      learnDir: 'C:\\learn',
      scratchDir: 'C:\\scratch',
    })
    expect(direct.file).toBe('C:\\Python\\python.exe')
    expect(direct.args).toEqual(['-m', 'poutine_learn_kernel'])
    expect(direct.args.join(' ')).not.toMatch(/helper|Sandbox/u)
    expect(direct.env.POUTINE_LEARN_DIR).toBe('C:\\learn')
    expect(direct.env.POUTINE_LEARN_SCRATCH).toBe('C:\\scratch')
    expect(direct.env.PYTHONPATH).toBe('C:\\sandbox')
  })

  it('uses session-scale wall and cpu caps, not a 10-minute wall from first open', () => {
    // PoutineSandboxHelper's positiveInteger rejects --wall-seconds 0, and the
    // monitor has no unlimited wall: it SIGKILLs when time since spawn,
    // including idle, exceeds the value (main.swift). Omitting the flag uses
    // the helper default of 1800s, which still kills a kernel Learn opened.
    // 8 hours is a study session; a cell's deadline is the kernel client.
    // CPU is accumulated process time for that same session. Memory and the
    // process cap stay.
    expect(learnKernelLimits.wallSeconds).toBe(8 * 60 * 60)
    expect(learnKernelLimits.wallSeconds).toBeGreaterThan(600)
    expect(flag(spec.args, '--wall-seconds')).toBe(String(8 * 60 * 60))
    expect(learnKernelLimits.cpuSeconds).toBe(8 * 60 * 60)
    expect(learnKernelLimits.cpuSeconds).toBeGreaterThan(300)
    expect(flag(spec.args, '--cpu-seconds')).toBe(String(8 * 60 * 60))
    expect(flag(spec.args, '--memory-mb')).toBe('2048')
    expect(flag(spec.args, '--max-processes')).toBe('16')
    expect(flag(spec.args, '--max-file-mb')).toBe('256')
    expect(spec.args).not.toContain('--local-port')
  })

  it('puts the helper stderr line on exit 122 and 125', () => {
    const wall = 'poutine-sandbox: The agent exceeded the wall-time limit (28800 s).'
    const setup = 'poutine-sandbox: The sandbox profile could not be applied: denied.'
    expect(learnKernelStopMessage(122, `noise\n${wall}\n`)).toBe(`The Learn kernel stopped (122). ${wall}`)
    expect(learnKernelStopMessage(125, setup)).toBe(`The Learn kernel stopped (125). ${setup}`)
    expect(learnKernelStopMessage(122, 'kernel traceback only')).toBe('The Learn kernel stopped (122).')
    expect(learnKernelStopMessage(1, wall)).toBe('The Learn kernel stopped (1).')
  })
})
