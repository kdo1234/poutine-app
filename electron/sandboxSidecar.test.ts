/**
 * The REAL Python sidecar (sandbox/poutine_sandbox_agent on the pinned
 * runtime with pydantic-ai) inside the real sandbox, with a scripted bridge
 * standing in for the renderer. Runs in `npm run ci` whenever the runtime is
 * available (see testFixtures/sandboxTestRuntime.ts).
 */
import { expect, it } from 'vitest'
import { describeUnlessMissing, describeOnOs } from '../src/test/skipPolicy'
import { SANDBOX_PROTOCOL_VERSION } from '../src/services/sandboxAgentProtocol'
import { maxSourceBytes } from '../src/domain/limits'
import { sandboxAgentTools } from '../src/services/sandboxAgentTools'
import { startSandboxRun, type SandboxLauncher, type SandboxRunEvent } from './sandboxBroker'
import { sandboxTestEnvironment, sandboxTestLaunch } from './testFixtures/sandboxTestRuntime'
import { at } from '../src/test/at';

const environment = await sandboxTestEnvironment()
const sandboxSystem = process.platform === 'darwin' || process.platform === 'linux'
const suite = sandboxSystem ? describeUnlessMissing(environment.skip, { mustRunInFullGate: true }) : describeOnOs(['darwin', 'linux'], 'sandboxed agents run on macOS and Linux')

type BridgeCall = { method: string; params: Record<string, unknown> }

async function runSidecar(
  taskSpec: Record<string, unknown>,
  bridge: (call: BridgeCall) => unknown,
) {
  const launcher = environment.launcher as SandboxLauncher
  const events: SandboxRunEvent[] = []
  const calls: BridgeCall[] = []
  const handle = startSandboxRun({
    taskSpec: { protocolVersion: SANDBOX_PROTOCOL_VERSION, maxSourceBytes, tools: sandboxAgentTools, ...taskSpec } as never,
    launch: ({ scratchDir, token, runId }) => sandboxTestLaunch(launcher, { scratchDir, token, runId }),
    onEvent: (event) => events.push(event),
    handleBridgeRequest: async (method, params) => {
      const call = { method, params }
      calls.push(call)
      return bridge(call)
    },
    timeoutMs: 120_000,
  })
  await handle.done
  const lines = events.flatMap((event) => (event.kind === 'line' ? [JSON.parse(event.line) as Record<string, unknown>] : []))
  return { lines, calls, exit: events.find((event) => event.kind === 'exit') as { code: number | null; error?: string } }
}

suite('real Python sidecar in the sandbox', () => {
  it('runs a pydantic-ai tool round-trip through the bridge and reports the result', async () => {
    const modelReplies = [
      { text: '', toolCalls: [{ id: 'c1', name: 'query_tasks', input: { query: 'overdue' } }], usage: { inputTokens: 11, outputTokens: 3 } },
      { text: 'You have 2 overdue tasks.', toolCalls: [], usage: { inputTokens: 25, outputTokens: 9 } },
    ]
    const { lines, calls, exit } = await runSidecar({ prompt: 'What is overdue?', sessionId: 'agentrun_real' }, ({ method }) => {
      if (method === 'run_model') return modelReplies.shift()
      if (method === 'query_tasks') return { totalCount: 2, items: [{ id: 'task_a' }, { id: 'task_b' }] }
      return {}
    })
    expect(exit.error).toBeUndefined()
    expect(exit.code).toBe(0)
    expect(lines.at(-1)).toMatchObject({
      type: 'result',
      subtype: 'success',
      result: 'You have 2 overdue tasks.',
      usage: { input_tokens: 36, output_tokens: 12 },
      session_id: 'agentrun_real',
    })
    expect(lines.some((line) => line.type === 'assistant')).toBe(true)
    expect(calls.map((call) => call.method)).toEqual(['run_model', 'query_tasks', 'run_model'])
  }, 150_000)

  it('runs agent-written Python (pandas + matplotlib) inside the same sandbox via run_python', async () => {
    const code = [
      'import pandas as pd, matplotlib.pyplot as plt',
      'df = pd.DataFrame({"hours": [2, 4, 6]})',
      'print("mean", df.hours.mean())',
      'df.plot().get_figure().savefig("chart.png")',
      'import os',
      'try:',
      '    home = os.path.expanduser("~")',
      '    seen = os.listdir(os.path.dirname(home))',
      // The Mac profile refuses the listing. Linux's sandbox has only the folders it was given, so
      // the parent of its scratch folder holds that folder and nothing else of the host's.
      '    print("confined" if seen == [os.path.basename(home)] else "escaped")',
      'except PermissionError:',
      '    print("confined")',
    ].join('\n')
    const modelReplies = [
      { text: '', toolCalls: [{ id: 'p1', name: 'run_python', input: { code } }], usage: { inputTokens: 5, outputTokens: 5 } },
      { text: 'Mean is 4.', toolCalls: [], usage: { inputTokens: 5, outputTokens: 3 } },
    ]
    const { lines, calls, exit } = await runSidecar({ prompt: 'Average my hours' }, ({ method }) => (method === 'run_model' ? modelReplies.shift() : {}))
    expect(exit.code).toBe(0)
    expect(lines.at(-1)).toMatchObject({ type: 'result', subtype: 'success', result: 'Mean is 4.' })
    // run_python never reaches the app: only the two model turns crossed the bridge.
    expect(calls.map((call) => call.method)).toEqual(['run_model', 'run_model'])
    const secondTurn = at(calls, 1).params.messages as Array<{ role: string; content: string }>
    const toolResult = JSON.parse(secondTurn.find((message) => message.role === 'tool')?.content ?? '{}') as {
      exitCode: number; stdout: string; files: Array<{ path: string }>
    }
    expect(toolResult.exitCode).toBe(0)
    expect(toolResult.stdout).toContain('mean 4.0')
    expect(toolResult.stdout).toContain('confined')
    expect(toolResult.files.map((file) => file.path)).toContain('chart.png')
  }, 150_000)
})
