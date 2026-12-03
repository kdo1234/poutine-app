import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, openListRow, realProfileWrites, removeTempRoot } from './electronHarness'

// E2: a desktop optional-engine (Whisper) chunk that failed keeps its audio in
// the temp retry dir (never the vault). The transcript shows "Retry
// transcription"; a successful retry appends the text and deletes the audio.
test('Retry transcription re-runs a failed chunk, appends its text and deletes the kept audio', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  const appTemp = join(root, 'tmp')
  const retryDir = join(appTemp, 'poutine-speech-retry')
  mkdirSync(retryDir, { recursive: true })
  const retryId = 'poutine-speech-00000000-0000-4000-8000-000000000001'
  writeFileSync(join(retryDir, `${retryId}.wav`), 'RIFF')
  writeFileSync(join(retryDir, `${retryId}.wav.json`), JSON.stringify({
    retryId, ownerId: 'transcript_demo_kickoff', extension: '.wav', createdAt: new Date().toISOString(), backend: 'whisper-cpp', language: 'en',
  }))
  // A Node script: a shell script does not run on Windows.
  const script = join(root, 'fake-whisper.cjs')
  writeFileSync(script, 'process.stdout.write("Riley will also buy compost for the new beds.\\n")\n')

  const app = await launchPoutine({ vault: 'seeded', root, env: { TMPDIR: appTemp, TEMP: appTemp, TMP: appTemp, POUTINE_TRANSCRIBE_COMMAND: JSON.stringify([process.execPath, script]) } })
  try {
    await app.page.getByRole('button', { name: 'Transcripts', exact: true }).click()
    await openListRow(app.page, 'Garden kickoff call')
    const panel = app.page.getByRole('region', { name: 'Garden kickoff call' })
    await expect(panel.getByText('1 audio segment failed to transcribe.')).toBeVisible()
    await panel.getByRole('button', { name: 'Retry transcription' }).click()
    await expect(panel.getByLabel('Transcript', { exact: true }).getByText(/compost for the new beds/u)).toBeVisible()
    // The button reads "Retrying…" until the retry has placed the text and discarded the kept clip,
    // so "Retry transcription" is gone before the discard lands: wait for both labels and the files.
    await expect(panel.getByRole('button', { name: /^(Retry transcription|Retrying…)$/u })).toHaveCount(0)
    await expect.poll(() => readdirSync(retryDir)).toEqual([])
    expect(existsSync(join(app.vaultPath ?? '', 'transcript', `${retryId}.wav`))).toBe(false)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
