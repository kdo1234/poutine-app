import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { errorNoticeReport, launchPoutine, removeTempRoot } from './electronHarness'

type Crossed = { isError: boolean; name: string; message: string; code: unknown; channel: unknown } | null

// R14: contextBridge strips every own property of a rejected Error but message and stack, so a
// handler's code only reaches the page through the transport's encode (main) and decode (page)
// (src/platform/ipcErrorTransport.ts). This runs the real bridge, which no unit test can.
test('an IPC rejection reaches the page with its code and channel, and a fresh vault boots clean', async () => {
  const app = await launchPoutine({ vault: 'empty' })
  const { page } = app
  const vault = app.vaultPath!
  try {
    // A fresh vault has no settings.yaml or extractor TOML: each read is absent, never an error,
    // so the boot goes on to make the Inbox project and shows no error notice.
    await expect.poll(() => existsSync(join(vault, 'project', 'project_inbox.toml')), { timeout: 30_000 }).toBe(true)
    await expect(page.locator('.error-notice'), await errorNoticeReport(app)).toHaveCount(0)
    // A7: a fresh vault's boot reads files that are not there; none of that is a handler error in the main log.
    expect(app.logs.filter((line) => /Error occurred in handler for 'vault:(readFile|moveFile)'/u.test(line))).toEqual([])

    const crossed = await page.evaluate(async (missingPath) => {
      const rejection = async (call: () => Promise<unknown>) => {
        try {
          await call()
          return null
        } catch (error) {
          const e = error as Error & { code?: unknown; ipcChannel?: unknown }
          return { isError: error instanceof Error, name: e.name, message: e.message, code: e.code, channel: e.ipcChannel }
        }
      }
      const api = window.poutine!
      return {
        missing: await rejection(() => api.readFile(missingPath)),
        // A real handler's own coded refusal: the channel table's validator (HUB1).
        badArgument: await rejection(() => api.readFile(42 as unknown as string)),
      }
    }, join(vault, 'settings', 'no-such-file.yaml')) as { missing: Crossed; badArgument: Crossed }

    expect(crossed.missing).toMatchObject({ isError: true, code: 'ENOENT', channel: 'vault:readFile' })
    expect(crossed.missing?.message).not.toMatch(/poutine-ipc-error|Error invoking remote method/u)
    expect(crossed.badArgument).toMatchObject({ isError: true, name: 'CodedError', code: 'ipc.bad-argument', channel: 'vault:readFile' })
  } finally {
    await app.close()
  }
  removeTempRoot(app)
})
