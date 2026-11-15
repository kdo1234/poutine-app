import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { allowSpecDial } from '../support/socketGuard'
import { launchPoutine, realProfileWrites, removeTempRoot } from './electronHarness'

// Opt-in, NOT hermetic: a real install from the public sources into a throwaway profile
// (POUTINE_REAL_INSTALL_SMOKE=1; about 830 MB from GitHub, PyPI and Hugging Face). It checks
// what the loopback fixtures cannot: the pinned mlx-lm runtime and MLX weights install from the
// real registries through Settings -> Components, Verify passes, and mlx_lm.server answers on
// the offline hub cache (HF_HUB_OFFLINE=1). The speech test does the same for mlx-whisper and
// mlx-audio with Whisper turbo and Canary weights (about 3 GB more), transcribing a clip `say`
// speaks, and installs the agents' Python runtime. Nothing touches the real profile.
const model = 'mlx-community/Qwen3.5-0.8B-4bit'

test('real install smoke: Install selected puts mlx-lm and a model in a temp profile, Verify passes, MLX chat answers offline', async () => {
  test.skip(process.env.POUTINE_REAL_INSTALL_SMOKE !== '1', 'opt-in: set POUTINE_REAL_INSTALL_SMOKE=1 (downloads about 830 MB)')
  test.skip(process.arch !== 'arm64', 'MLX needs Apple silicon')
  test.setTimeout(45 * 60_000)
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const page = app.page
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Components', exact: true }).scrollIntoViewIfNeeded()
    const runtime = page.locator('#component-row-mlx-lm')
    const weights = page.locator('#component-row-hf-mlx-community-qwen3-5-0-8b-4bit')
    await runtime.getByRole('checkbox').check()
    await weights.getByRole('checkbox').check()
    await page.getByRole('button', { name: /^Install selected/ }).click()
    for (const row of [runtime, weights]) {
      await expect(row.getByText('Installed', { exact: true })).toBeVisible({ timeout: 40 * 60_000 })
    }
    await runtime.getByRole('button', { name: 'Verify' }).click()
    await expect(runtime.getByText(/^Verified: all \d+ files match\.$/)).toBeVisible({ timeout: 120_000 })
    await weights.getByRole('button', { name: 'Verify' }).click()
    await expect(weights.getByText(/^Verified: all \d+ files match\.$/)).toBeVisible({ timeout: 120_000 })

    const server = await page.evaluate(async (id) => (window as unknown as { poutine: { mlx: { ensureServer: (m: string) => Promise<{ baseUrl: string } | { error: string }> } } }).poutine.mlx.ensureServer(id), model)
    expect(server).toHaveProperty('baseUrl')
    const baseUrl = (server as { baseUrl: string }).baseUrl
    allowSpecDial(baseUrl) // the MLX server the app started (socket guard)
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say hello in one word.' }], max_tokens: 16 }),
    })
    expect(response.status).toBe(200)
    // A hybrid thinking model may spend these few tokens thinking: the model generated, offline.
    const reply = await response.json() as { choices?: Array<{ message?: unknown }>; usage?: { completion_tokens?: number } }
    expect(reply.choices?.[0]?.message).toBeTruthy()
    expect(reply.usage?.completion_tokens ?? 0).toBeGreaterThan(0)

    // Remove stops mlx_lm.server first, then deletes only the component's folder.
    const removed = await page.evaluate(async () => (window as unknown as { poutine: { componentsRemove: (id: string) => Promise<{ ok: boolean }> } }).poutine.componentsRemove('mlx-lm'))
    expect(removed).toEqual({ ok: true })
    await expect(runtime.getByText('Not installed', { exact: true })).toBeVisible()
    await expect(fetch(`${baseUrl}/v1/models`)).rejects.toThrow()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

/** A 16 kHz mono WAV of `text`, spoken by macOS `say`. */
function spokenClip(text: string): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), 'poutine-real-speech-'))
  try {
    const file = join(dir, 'clip.wav')
    execFileSync('/usr/bin/say', ['-o', file, '--data-format=LEI16@16000', text])
    return new Uint8Array(readFileSync(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('real install smoke: mlx-whisper, mlx-audio, their weights and the Python runtime install, Verify passes, both transcribe offline', async () => {
  test.skip(process.env.POUTINE_REAL_INSTALL_SMOKE !== '1', 'opt-in: set POUTINE_REAL_INSTALL_SMOKE=1 (downloads about 3.2 GB)')
  test.skip(process.arch !== 'arm64', 'MLX needs Apple silicon')
  test.setTimeout(90 * 60_000)
  const clip = spokenClip('The quick brown fox jumps over the lazy dog.')
  const app = await launchPoutine({ vault: 'seeded' })
  try {
    const page = app.page
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Components', exact: true }).scrollIntoViewIfNeeded()
    const rows = ['python-runtime', 'mlx-whisper', 'hf-mlx-community-whisper-large-v3-turbo', 'mlx-audio', 'hf-mediform-canary-1b-v2-mlx-q8'].map((id) => page.locator(`#component-row-${id}`))
    for (const row of rows) await row.getByRole('checkbox').check()
    await page.getByRole('button', { name: /^Install selected/ }).click()
    for (const row of rows) await expect(row.getByText('Installed', { exact: true })).toBeVisible({ timeout: 80 * 60_000 })
    for (const row of rows) {
      await row.getByRole('button', { name: 'Verify' }).click()
      await expect(row.getByText(/^Verified: all \d+ files match\.$/)).toBeVisible({ timeout: 300_000 })
    }
    for (const backend of ['mlx-whisper', 'canary'] as const) {
      const result = await page.evaluate(async ({ bytes, backend }) => (window as unknown as { poutine: { transcribeAudio: (b: Uint8Array, m: string, o: object) => Promise<{ text: string; reason?: string }> } }).poutine
        .transcribeAudio(new Uint8Array(bytes), 'audio/wav', { backend, language: 'en', requireOnDevice: true }), { bytes: Array.from(clip), backend })
      expect(result.text, `${backend}: ${result.reason ?? ''}`).toMatch(/quick brown fox/i)
    }
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
