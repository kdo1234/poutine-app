/**
 * Launch the Learn Python kernel through PoutineSandboxHelper (SEC-3).
 *
 * The helper's default profile is the agent profile: deny by default, no
 * network operation at all. This launch never passes `--local-port`, so the
 * Claude proxy grant is not added. The kernel reads the lesson tree and
 * writes only its scratch directory. There is no unsandboxed fallback.
 */
import { join } from 'node:path'
import { markdownTextLines } from '../src/domain/markdownLineEndings'

export type LearnKernelLaunch = {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

/**
 * Session caps for the one Learn kernel process.
 * `--wall-seconds 0` is rejected (the helper's positiveInteger) and there is
 * no unlimited wall: idle time from spawn counts. Omitting the flag uses the
 * helper default of 1800s, which still kills an open Learn session. A cell's
 * deadline is the kernel client. Memory and the process cap are unchanged.
 */
export const learnKernelLimits = {
  cpuSeconds: 8 * 60 * 60,
  memoryMb: 2048,
  wallSeconds: 8 * 60 * 60,
  maxProcesses: 16,
  maxFileMb: 256,
} as const

const helperStderrPrefix = 'poutine-sandbox: '

/** Exit line for the kernel. 122 and 125 keep the helper's `poutine-sandbox:` stderr line. */
export function learnKernelStopMessage(code: number | null, stderrTail: string): string {
  const stopped = `The Learn kernel stopped (${code ?? 'signal'}).`
  if (code !== 122 && code !== 125) return stopped
  const helperLine = markdownTextLines(stderrTail)
    .map((line) => line.trim())
    .reverse()
    .find((line) => line.startsWith(helperStderrPrefix))
  return helperLine ? `${stopped} ${helperLine}` : stopped
}

/** Helper argv for one kernel process. `kernelDir` is the directory that contains `poutine_learn_kernel`. */
export function learnKernelLaunch(options: {
  helper: string
  pythonDir: string
  python: string
  kernelDir: string
  learnDir: string
  scratchDir: string
}): LearnKernelLaunch {
  const env: Record<string, string> = {
    HOME: options.scratchDir,
    TMPDIR: join(options.scratchDir, 'tmp'),
    LANG: 'en_US.UTF-8',
    PYTHONPATH: options.kernelDir,
    PYTHONNOUSERSITE: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
    POUTINE_LEARN_DIR: options.learnDir,
    POUTINE_LEARN_SCRATCH: options.scratchDir,
  }
  const args = [
    'run',
    '--runtime', options.pythonDir,
    '--scratch', options.scratchDir,
    '--read-only', options.kernelDir,
    '--read-only', options.learnDir,
    '--cpu-seconds', String(learnKernelLimits.cpuSeconds),
    '--memory-mb', String(learnKernelLimits.memoryMb),
    '--wall-seconds', String(learnKernelLimits.wallSeconds),
    '--max-processes', String(learnKernelLimits.maxProcesses),
    '--max-file-mb', String(learnKernelLimits.maxFileMb),
  ]
  for (const [key, value] of Object.entries(env)) args.push('--env', `${key}=${value}`)
  args.push('--', options.python, '-m', 'poutine_learn_kernel')
  return { file: options.helper, args, cwd: options.scratchDir, env: {} }
}

/**
 * Windows launch: the pinned CPython, no helper. The kernel still reads stdin.
 * Mac keeps `learnKernelLaunch` and does not call this.
 */
export function learnKernelDirectLaunch(options: {
  python: string
  kernelDir: string
  learnDir: string
  scratchDir: string
}): LearnKernelLaunch {
  return {
    file: options.python,
    args: ['-m', 'poutine_learn_kernel'],
    cwd: options.scratchDir,
    env: {
      HOME: options.scratchDir,
      TMPDIR: join(options.scratchDir, 'tmp'),
      LANG: 'en_US.UTF-8',
      PYTHONPATH: options.kernelDir,
      PYTHONNOUSERSITE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1',
      POUTINE_LEARN_DIR: options.learnDir,
      POUTINE_LEARN_SCRATCH: options.scratchDir,
    },
  }
}
