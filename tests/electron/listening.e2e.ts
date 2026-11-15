import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './electronTest'
import { launchPoutine, learnSidebarButton, realProfileWrites, removeTempRoot, repoRoot, type PoutineApp } from './electronHarness'
import { findVaultFile } from './vaultFiles'
import { seedDemoVault } from '../../scripts/lib/demoVault.mjs'
import { installedLearnPackFile } from '../support/learnPackFixture'
import { at } from '../../src/test/at';

// Learn listening mode on the Mac (docs/learn/listening-mode-design.md, wave 3): the real
// renderer player plays the bundled `learn-audio` files (materialised by `learn:audio:build`,
// copied into dist/ by the build) through one HTMLAudioElement. The walk is seeded so its order
// is known: Up next (gpt-overview, a concept chapter), then one due review card (softmax#0, a
// quiz), then new concepts.

const upNextSlug = 'gpt-overview'
const upNextTitle = 'The whole GPT in one picture'
// The softmax page's first card, by its stable id (docs/learn/pack-contract.md §5: the positional
// `softmax#0` form is retired and such a card is discarded on load).
const quizLearnRef = 'softmax#card:name-soft-max-instead-just'
const quizCardId = 'card_listen_softmax0'
// The card was already reviewed twice: a review must append to this log, never replace it.
const priorReviews = [
  { at: '2026-08-20T09:00:00.000Z', grade: 'good', scheduler: 'fsrs' },
  { at: '2026-08-25T09:00:00.000Z', grade: 'hard', scheduler: 'fsrs' },
]

type Manifest = { units: Record<string, { audioHash: string }> }
const manifest = JSON.parse(readFileSync(join(repoRoot, 'src/learn/pack/learnAudio.manifest.json'), 'utf8')) as Manifest
const audioFile = (unitId: string) => {
  const unit = manifest.units[unitId]
  if (!unit) throw new Error(`No Learn audio unit ${unitId} in learnAudio.manifest.json`)
  return `${unit.audioHash}.m4a`
}

function seedListeningVault(vaultPath: string) {
  const write = (path: string, text: string) => {
    mkdirSync(join(vaultPath, path, '..'), { recursive: true })
    writeFileSync(join(vaultPath, path), text)
  }
  // The bundled pack is installed: without it Learn shows only the library.
  const learnpack = installedLearnPackFile()
  write(learnpack.path, learnpack.text)
  // Softmax is done (so it is not "new") and its first card is due: one review chapter.
  write('study/study_softmax.md', [
    '+++', 'format = "poutine.study.v1"', 'id = "study_softmax"', 'createdAt = 2026-09-01T10:00:00.000Z', 'updatedAt = 2026-09-01T10:00:00.000Z',
    'pinned = false', 'archived = false', 'slug = "softmax"', 'state = "done"', 'known = false', 'startedAt = 2026-09-01T10:00:00.000Z',
    'doneAt = 2026-09-01T11:00:00.000Z', 'upNextReadLater = false', '+++', '', '',
  ].join('\n'))
  // gpt-overview is in Up next: the walk's first chapter.
  write('study/study_gptoverview.md', [
    '+++', 'format = "poutine.study.v1"', 'id = "study_gptoverview"', 'createdAt = 2026-09-01T10:00:00.000Z', 'updatedAt = 2026-09-01T10:00:00.000Z',
    'pinned = false', 'archived = false', 'slug = "gpt-overview"', 'state = "in-progress"', 'known = false', 'startedAt = 2026-09-01T10:00:00.000Z',
    'upNextAt = 2026-09-02T10:00:00.000Z', 'upNextReadLater = false', '+++', '', '',
  ].join('\n'))
  write(`card/${quizCardId}.toml`, [
    'format = "poutine.card.v1"', `id = "${quizCardId}"`, 'createdAt = 2026-09-01T11:00:00.000Z', 'updatedAt = 2026-09-01T11:00:00.000Z',
    'pinned = false', 'archived = false', 'front = "Why \\"soft\\" max instead of just \\"max\\"?"', 'back = "It is differentiable."',
    'sourceId = "study_softmax"', 'easeFactor = 2.5', 'intervalDays = 0', 'repetitions = 0', 'dueDate = 2026-09-01', 'lastReviewedAt = ""',
    'suspended = false', 'cardType = "name"', `learnRef = "${quizLearnRef}"`, 'lapses = 0', 'scheduler = ""', 'fsrsStability = 0',
    'fsrsDifficulty = 0', 'fsrsState = ""', 'fsrsLastReview = ""', `reviewLog = ${JSON.stringify(JSON.stringify(priorReviews))}`, '',
  ].join('\n'))
}

type AudioState = { src: string; time: number; paused: boolean; error: number | null }
type ProbeWindow = Window & { __listenProbe?: { audio: HTMLMediaElement | null; seeks: Array<{ src: string; from: number; to: number }>; playing: string[] } }

/**
 * Records the player's audio element (created on its first `play()`) and every seek. The element is
 * muted here: the test checks playback, it doesn't need to be heard.
 */
async function installAudioProbe(page: Page) {
  await page.evaluate(() => {
    const w = window as ProbeWindow
    if (w.__listenProbe) return
    const probe: NonNullable<ProbeWindow['__listenProbe']> = { audio: null, seeks: [], playing: [] }
    w.__listenProbe = probe
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
      configurable: true,
      get(this: HTMLMediaElement) { return time.get!.call(this) as number },
      set(this: HTMLMediaElement, value: number) {
        probe.seeks.push({ src: this.src, from: time.get!.call(this) as number, to: value })
        time.set!.call(this, value)
      },
    })
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (!probe.audio) {
        probe.audio = this
        this.addEventListener('playing', () => probe.playing.push(this.src))
      }
      this.muted = true
      return play.call(this)
    }
  })
}

async function audioState(page: Page): Promise<AudioState | null> {
  return await page.evaluate(() => {
    const audio = (window as ProbeWindow).__listenProbe?.audio
    return audio ? { src: audio.src, time: audio.currentTime, paused: audio.paused, error: audio.error?.code ?? null } : null
  })
}

async function seeks(page: Page) {
  return await page.evaluate(() => [...((window as ProbeWindow).__listenProbe?.seeks ?? [])])
}

async function playingSources(page: Page) {
  return await page.evaluate(() => [...((window as ProbeWindow).__listenProbe?.playing ?? [])])
}

/** Waits until the element plays `file` (a bundled `<audioHash>.m4a`) and its clock moves past `beyond` seconds. */
async function expectPlaying(page: Page, file: string, beyond = 0.3) {
  await expect.poll(async () => {
    const state = await audioState(page)
    return state && state.src.endsWith(`/learn-audio/${file}`) && !state.paused && state.error === null && state.time > beyond
  }, { timeout: 20_000, message: `expected learn-audio/${file} to play` }).toBe(true)
}

async function openListen(page: Page) {
  await learnSidebarButton(page).click()
  await expect(page.locator('.learn-panel')).toBeVisible()
  await page.locator('.learn-panel-nav').getByRole('button', { name: 'Listen' }).click()
  return page.getByRole('region', { name: 'Listen' })
}

let app: PoutineApp | null = null

test.afterEach(async () => {
  if (!app) return
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
  app = null
})

/** Rendered audio exists only where learn:audio:build or its shared cache has run (not on a fresh ci machine). */
function bundledLearnAudioCount(): number {
  const dir = join(repoRoot, 'public', 'learn-audio')
  return existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.m4a')).length : 0
}

test('a 15 min walk plays the bundled audio, repeats, resumes after a relaunch, skips and grades a quiz card', async () => {
  test.skip(bundledLearnAudioCount() === 0, 'No rendered Learn audio in public/learn-audio: run npm run learn:audio:build (the e2e setup only materialises from the shared cache).')
  test.setTimeout(240_000)
  // The demo vault plus the listening objects, in place before the app first indexes it.
  const root = mkdtempSync(join(tmpdir(), 'poutine-e2e-'))
  mkdirSync(join(root, 'vault'), { recursive: true })
  seedDemoVault(join(root, 'vault'))
  seedListeningVault(join(root, 'vault'))
  app = await launchPoutine({ vault: 'seeded', root })
  let { page } = app
  const vaultPath = app.vaultPath!

  const setup = await openListen(page)
  await expect(setup.getByText('1 in Up next · 1 card due')).toBeVisible({ timeout: 30_000 })
  await setup.getByRole('button', { name: '15 min', exact: true }).click()
  await expect(setup.getByRole('button', { name: '15 min', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await installAudioProbe(page)
  await setup.getByRole('button', { name: 'Start a 15 min walk' }).click()

  // A walk loads; its first chapter is the Up next concept.
  const listening = page.getByRole('region', { name: 'Listening' })
  await expect(listening.locator('.learn-listening-chapter')).toHaveText(upNextTitle)
  await expect(listening.locator('.learn-listening-meta')).toContainText(/Chapter 1 of \d+/u)
  await expect(listening.locator('.learn-listening-meta')).not.toContainText('System voice')

  // The audio is the bundled file, read from the built app's learn-audio folder, and it plays.
  await expectPlaying(page, audioFile(`section:${upNextSlug}:title`), 0.2)
  const first = (await audioState(page))!
  // The bundled clip comes from the renderer's own app://poutine origin (electron/appProtocol.ts), served from dist/.
  expect(first.src.startsWith('app://poutine/')).toBe(true)
  expect(existsSync(join(repoRoot, 'dist', decodeURIComponent(new URL(first.src).pathname)))).toBe(true)
  expect(await playingSources(page)).toContain(first.src)

  // Pause (once the clock is well into a sentence): the synced resume fields land on the study.
  let paused: AudioState | null = null
  for (let attempt = 0; attempt < 3 && !paused; attempt += 1) {
    await expect.poll(async () => (await audioState(page))?.time ?? 0, { timeout: 20_000 }).toBeGreaterThan(1.2)
    await listening.getByRole('button', { name: 'Pause' }).click()
    await expect(listening.getByRole('button', { name: 'Play' })).toBeVisible()
    const state = (await audioState(page))!
    expect(state.paused).toBe(true)
    if (state.time >= 0.3) paused = state
    else await listening.getByRole('button', { name: 'Play' }).click()
  }
  expect(paused).not.toBeNull()
  await expect.poll(() => findVaultFile(vaultPath, 'study', /^id = "study_gptoverview"$/mu)?.text ?? '', { timeout: 15_000 })
    .toMatch(/^listenedAt = \d{4}-\d{2}-\d{2}T/mu)
  const study = findVaultFile(vaultPath, 'study', /^id = "study_gptoverview"$/mu)!.text
  expect(study).toMatch(new RegExp(`^listenedUnit = "section:${upNextSlug}:[a-zA-Z]+"$`, 'mu'))
  expect(study).toMatch(/^listenedSentence = \d+$/mu)

  // Repeat sentence seeks back to the current sentence's start and plays from there.
  const seeksBefore = (await seeks(page)).length
  await listening.getByRole('button', { name: 'Repeat sentence' }).click()
  await expect.poll(async () => (await seeks(page)).slice(seeksBefore).some((seek) => seek.src === paused!.src && seek.to < paused!.time), { timeout: 10_000 }).toBe(true)
  await expect(listening.getByRole('button', { name: 'Pause' })).toBeVisible()
  await expect.poll(async () => (await audioState(page))?.paused, { timeout: 10_000 }).toBe(false)

  // After a relaunch (the Mac app's reload: its renderer vetoes in-window unloads while it flushes
  // unsaved data) the screen offers to resume the concept.
  await app.close()
  app = await launchPoutine({ vault: 'seeded', root })
  page = app.page
  const afterRelaunch = await openListen(page)
  const resume = afterRelaunch.getByRole('button', { name: `Resume ${upNextTitle}` })
  await expect(resume).toBeVisible({ timeout: 30_000 })
  await expect(afterRelaunch.getByText(/^Last listened /u)).toBeVisible()
  const listeningAgain = page.getByRole('region', { name: 'Listening' })

  await installAudioProbe(page)
  await resume.click()
  await expect(listeningAgain.locator('.learn-listening-chapter')).toHaveText(upNextTitle)
  await expect.poll(async () => (await audioState(page))?.src ?? '', { timeout: 20_000 }).toContain(`/learn-audio/`)

  // Next track: on to the review card, a quiz chapter.
  await listeningAgain.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(listeningAgain.locator('.learn-listening-chapter')).toHaveText('Review: Softmax')
  await expect(listeningAgain.locator('.learn-listening-meta')).toContainText(/Review 2 of \d+/u)
  await expectPlaying(page, audioFile(`card:${quizLearnRef}:front`), 0.1)

  // Got it grades the vault card and plays the answer.
  const quiz = listeningAgain.getByRole('group', { name: 'Answer' })
  await expect(quiz.getByRole('button', { name: 'Missed it' })).toBeVisible()
  const cardBefore = findVaultFile(vaultPath, 'card', new RegExp(`^id = "${quizCardId}"$`, 'mu'))!.text
  expect(cardBefore).toContain(at(priorReviews, 1).at)
  await quiz.getByRole('button', { name: 'Got it' }).click()
  await expectPlaying(page, audioFile(`card:${quizLearnRef}:back`), 0.1)
  await expect.poll(() => findVaultFile(vaultPath, 'card', new RegExp(`^id = "${quizCardId}"$`, 'mu'))?.text ?? '', { timeout: 15_000 })
    .toMatch(/^lastReviewedAt = "?\d{4}-\d{2}-\d{2}/mu)
  const cardAfter = findVaultFile(vaultPath, 'card', new RegExp(`^id = "${quizCardId}"$`, 'mu'))!.text
  // The earlier reviews are kept and this one is appended (a read-model row leaves the log out).
  const logLine = cardAfter.split('\n').find((line) => line.startsWith('reviewLog = ')) ?? ''
  for (const prior of priorReviews) expect(logLine).toContain(prior.at)
  expect(logLine.match(/grade/gu)).toHaveLength(priorReviews.length + 1)
  expect(cardAfter).not.toMatch(/^dueDate = 2026-09-01$/mu)

  await listeningAgain.getByRole('button', { name: 'End walk' }).click()
  await expect(page.getByRole('region', { name: 'Listen' })).toBeVisible()
})
