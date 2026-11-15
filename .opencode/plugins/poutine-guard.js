// OpenCode 2.2 plugin. setup() registers the execute.before hook. A thrown Error is the
// refusal the model sees. The shell tool is named shell (bash is the older name). A patch
// is named patch or apply_patch. The wrapper at scripts/dev/opencode-guard.mjs checks the
// command or path with scripts/dev/wait-loop-guard.mjs. Exit 0 allows. Anything else throws.
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = resolve(dirname(fileURLToPath(import.meta.url)), '../../scripts/dev/opencode-guard.mjs')

export default {
  id: 'poutine-guard',
  async setup(ctx) {
    await ctx.tool.hook('execute.before', (event) => {
      const result = spawnSync(process.execPath, [script], {
        input: JSON.stringify({ tool: event?.tool, args: event?.input ?? {} }),
        encoding: 'utf8',
      })
      if (result.status === 0) return
      const reason = (result.stderr || result.stdout || result.error?.message || 'the poutine guard failed').trim()
      throw new Error(reason)
    })
  },
}
