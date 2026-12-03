import { onlyOnOs } from '../support/onOs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chatToolApprovalRearmMs } from '../../src/components/ChatToolApprovalDialog'
import { expect, test } from './electronTest'
import { launchWithControlSocket, realProfileWrites, removeTempRoot, repoRoot, testControl } from './electronHarness'
import { createBlankObjectRecord } from '../../src/domain/objectCreation'
import { serializeWorkspaceObject } from '../../src/domain/objectYaml'
import { vaultPathForObject } from '../../src/domain/objectSchemas'
import type { RoutineRecord } from '../../src/domain/types'
import { findVaultFile, vaultFolderFiles } from './vaultFiles'

// DS4-01: a chat write approval dialog keeps the page inert, takes real Approve and
// Deny clicks, and ignores a second click that lands on the following write.

type WriteFinish = { approvalId: string; output: unknown }
type InertProbe = {
  rootInert: boolean
  taskInert: boolean
  approveInert: boolean
  hitIsTask: boolean
  hitClass: string
}

const evidenceRoot = join(repoRoot, 'test-results', 'electron', 'ds4-live')

function noteInput(marker: string) {
  return { kind: 'note', fields: { body: marker } }
}

test('DS4-01 approval dialog blocks the page and keeps Approve and Deny distinct', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(180_000)
  const root = mkdtempSync(join(tmpdir(), 'poutine-ds401-'))
  const { app, socket } = await launchWithControlSocket({ root })
  let markerSerial = 0
  const marker = (suffix: string) => `ds401${suffix}${markerSerial += 1}`
  try {
    mkdirSync(evidenceRoot, { recursive: true })
    const { page, vaultPath } = app
    if (!vaultPath) throw new Error('The seeded vault is missing.')
    const taskButton = page.getByRole('button', { name: 'Create task from sidebar' })
    await taskButton.waitFor()
    const newTaskCount = () => page.getByRole('region', { name: 'New task' }).count()

    const begin = (body: string) => testControl<{ requestId: string }>(socket, 'chat-write.begin', { name: 'create_object', input: noteInput(body) })
    const finish = (requestId: string) => testControl<WriteFinish>(socket, 'chat-write.finish', { requestId })
    const dialogFor = (body: string) => page.getByRole('dialog', { name: /wants to create a note/ }).filter({ hasText: body })
    // Every shown dialog ignores clicks for its first chatToolApprovalRearmMs (FR41): click until this one takes it.
    const decideWhenArmed = async (body: string, name: 'Approve' | 'Deny') => {
      await expect(async () => {
        await dialogFor(body).getByRole('button', { name }).click({ timeout: 1000 })
        await expect(dialogFor(body)).toBeHidden({ timeout: 150 })
      }).toPass({ timeout: chatToolApprovalRearmMs * 10 })
    }

    const denied = marker('deny')
    const opened = await begin(denied)
    await expect(dialogFor(denied)).toBeVisible()
    await page.screenshot({ path: join(evidenceRoot, 'ds4-01-dialog.png') })
    const probe = await page.evaluate((): InertProbe => {
      const rootEl = document.getElementById('root')
      const buttons = [...document.querySelectorAll('button')]
      const task = buttons.find((button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').includes('Create task from sidebar')) ?? null
      const approve = buttons.find((button) => button.textContent?.trim() === 'Approve') ?? null
      const box = task?.getBoundingClientRect()
      const hit = box ? document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) : null
      const marked = (element: Element | null) => {
        let node = element
        while (node) {
          if (node instanceof HTMLElement && node.hasAttribute('inert')) return true
          node = node.parentElement
        }
        return false
      }
      return {
        rootInert: rootEl?.hasAttribute('inert') ?? false,
        taskInert: marked(task),
        approveInert: marked(approve),
        hitIsTask: hit === task,
        hitClass: hit instanceof HTMLElement ? hit.className : '',
      }
    })
    expect(probe.rootInert).toBe(false)
    expect(probe.taskInert).toBe(true)
    expect(probe.approveInert).toBe(false)
    expect(probe.hitIsTask).toBe(false)
    const tasksBefore = await newTaskCount()
    const box = await taskButton.boundingBox()
    if (!box) throw new Error('The sidebar task button has no box.')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    expect(await newTaskCount()).toBe(tasksBefore)
    if (await dialogFor(denied).isVisible()) await decideWhenArmed(denied, 'Deny')
    const deniedResult = await finish(opened.requestId)
    expect(deniedResult.approvalId).toBe('')
    expect(deniedResult.output).toBeNull()
    expect(findVaultFile(vaultPath, 'note', new RegExp(denied))).toBeNull()
    if (!(await dialogFor(denied).isVisible())) {
      const explicit = marker('denybutton')
      const again = await begin(explicit)
      await expect(dialogFor(explicit)).toBeVisible()
      await decideWhenArmed(explicit, 'Deny')
      const explicitResult = await finish(again.requestId)
      expect(explicitResult.approvalId).toBe('')
      expect(findVaultFile(vaultPath, 'note', new RegExp(explicit))).toBeNull()
    }

    const approved = marker('approve')
    const writing = await begin(approved)
    await expect(dialogFor(approved)).toBeVisible()
    await decideWhenArmed(approved, 'Approve')
    const approvedResult = await finish(writing.requestId)
    expect(approvedResult.approvalId.length).toBeGreaterThan(0)
    expect(findVaultFile(vaultPath, 'note', new RegExp(approved))?.text).toContain(approved)

    const first = marker('first')
    const second = marker('second')
    const firstWrite = await begin(first)
    const secondWrite = await begin(second)
    await page.evaluate((body) => {
      const host = window as Window & { __ds4SecondAt?: number }
      const watch = new MutationObserver(() => {
        if (host.__ds4SecondAt) return
        const text = document.querySelector('[role="dialog"] pre')?.textContent ?? ''
        if (text.includes(body)) host.__ds4SecondAt = Date.now()
      })
      watch.observe(document.body, { subtree: true, childList: true, characterData: true })
    }, second)
    await expect(dialogFor(first)).toBeVisible()
    await decideWhenArmed(first, 'Approve')
    await expect(dialogFor(second)).toBeVisible()
    const seenAt = await page.evaluate(() => (window as Window & { __ds4SecondAt?: number }).__ds4SecondAt ?? 0)
    const approveBox = await page.getByRole('button', { name: 'Approve' }).boundingBox()
    if (!approveBox || !seenAt) throw new Error('The following write dialog did not present an Approve button.')
    await page.mouse.click(approveBox.x + approveBox.width / 2, approveBox.y + approveBox.height / 2)
    const gap = Date.now() - seenAt
    testInfo.annotations.push({ type: 'rearm-gap-ms', description: String(gap) })
    if (gap >= chatToolApprovalRearmMs) {
      throw new Error(`Inconclusive: the second Approve click was ${gap}ms after the next dialog, past the ${chatToolApprovalRearmMs}ms rearm.`)
    }
    await expect(dialogFor(second)).toBeVisible()
    const firstResult = await finish(firstWrite.requestId)
    expect(firstResult.approvalId.length).toBeGreaterThan(0)
    expect(findVaultFile(vaultPath, 'note', new RegExp(first))?.text).toContain(first)
    await page.waitForTimeout(chatToolApprovalRearmMs + 200)
    await dialogFor(second).getByRole('button', { name: 'Deny' }).click()
    const secondResult = await finish(secondWrite.requestId)
    expect(secondResult.approvalId).toBe('')
    expect(findVaultFile(vaultPath, 'note', new RegExp(second))).toBeNull()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// AI11 + D-SJ4: Cancel of the run clears its pending approval card and nothing is written; a queue shows "1 of N" and the time left.
test('AI11 the approval card clears when its run is cancelled, and a queue shows its place', async ({ browserName: _browserName }) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'poutine-ai11-'))
  const { app, socket } = await launchWithControlSocket({ root })
  try {
    const { page, vaultPath } = app
    if (!vaultPath) throw new Error('The seeded vault is missing.')
    await page.getByRole('button', { name: 'Create task from sidebar' }).waitFor()
    const begin = (body: string) => testControl<{ requestId: string }>(socket, 'chat-write.begin', { name: 'create_object', input: noteInput(body) })
    const dialogFor = (body: string) => page.getByRole('dialog', { name: /wants to create a note/ }).filter({ hasText: body })
    const first = await begin('ai11first')
    await begin('ai11second')
    await expect(dialogFor('ai11first')).toBeVisible()
    // 95aca06c6: a chat's dialog has no timer, so the note is only the place in the queue.
    await expect(dialogFor('ai11first').getByLabel('Approval queue')).toHaveText('Request 1 of 2')
    await testControl(socket, 'chat-write.cancel', { requestId: first.requestId })
    await expect(dialogFor('ai11first')).toBeHidden()
    await expect(dialogFor('ai11second')).toBeVisible()
    expect(findVaultFile(vaultPath, 'note', /ai11first/)).toBeNull()
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

// RUN-ROUTINE-GATE: chat's run_routine goes through the same dialog, names the routine, runs once per
// Approve and never when denied, and an Off routine is refused with no dialog at all.
test('run_routine asks by the routine\'s name, Deny runs nothing, Approve runs once, and an Off routine is refused', async ({ browserName: _browserName }, testInfo) => {
  onlyOnOs(test, ['darwin'], 'canRunRoutines is off on this system (shared/poutine-rules/rules/capabilities)')
  test.setTimeout(180_000)
  const root = mkdtempSync(join(tmpdir(), 'poutine-runroutine-'))
  const { app, socket } = await launchWithControlSocket({ root })
  try {
    const { page, vaultPath } = app
    if (!vaultPath) throw new Error('The seeded vault is missing.')
    await page.getByRole('button', { name: 'Create task from sidebar' }).waitFor()
    const name = 'Gate fixture routine'
    const begin = (tool: string, input: Record<string, unknown>) => testControl<{ requestId: string }>(socket, 'chat-write.begin', { name: tool, input })
    const finish = (requestId: string) => testControl<WriteFinish>(socket, 'chat-write.finish', { requestId })
    const decideWhenArmed = async (title: RegExp, decision: 'Approve' | 'Deny') => {
      const dialog = page.getByRole('dialog', { name: title })
      await expect(async () => {
        await dialog.getByRole('button', { name: decision }).click({ timeout: 1000 })
        await expect(dialog).toBeHidden({ timeout: 150 })
      }).toPass({ timeout: chatToolApprovalRearmMs * 10 })
    }

    // Decision 13: a chat writes no routine, so the routines are files in the vault, as a person's sync would bring them.
    const seedRoutine = (routineId: string, fields: Partial<RoutineRecord>) => {
      const now = new Date().toISOString()
      const record = createBlankObjectRecord('routine', { id: routineId, name, ...fields, createdAt: now, updatedAt: now })
      mkdirSync(join(vaultPath, 'routine'), { recursive: true })
      writeFileSync(join(vaultPath, vaultPathForObject('routine', routineId)), serializeWorkspaceObject('routine', record, { preserveUnknownFrom: null }))
    }
    // A routine runs only on the device it names, so the On routine names this one, as the Runs on picker would.
    // The id the app runs routines under is its sync id (the main process's device identity), not the renderer's lease id.
    const deviceId = await page.evaluate(async () => (await (window as unknown as { poutine: { deviceIdentity: () => Promise<{ deviceId: string }> } }).poutine.deviceIdentity()).deviceId)
    if (!deviceId) throw new Error('This device has no sync device id yet.')
    const id = 'routine_gate_on'
    const offId = 'routine_gate_off'
    seedRoutine(offId, { enabled: false })
    seedRoutine(id, { enabled: true, enabledAt: new Date().toISOString(), runsOnDeviceId: deviceId, actionType: 'sandbox', writeApproval: 'deny', prompt: 'Say hello.' })
    const reports = () => Object.values(vaultFolderFiles(vaultPath, 'report')).filter((text) => text.includes(id))

    // A chat cannot create a routine: refused even when the person approves.
    const creating = await testControl<{ requestId: string }>(socket, 'chat-write.begin', { name: 'create_object', input: { kind: 'routine', fields: { name, cron: '0 5 * * *', prompt: 'Say hello.' } }, expectRefusal: true })
    await decideWhenArmed(/wants to create/, 'Approve')
    expect(JSON.parse(String((await finish(creating.requestId)).output))).toMatchObject({ ok: false, error: expect.stringMatching(/^\$\.kind must be one of (?!.*routine)/) })
    expect(Object.keys(vaultFolderFiles(vaultPath, 'routine')).sort()).toEqual(['routine_demo_weekly_review.toml', `${offId}.toml`, `${id}.toml`])

    // An Off routine: refused, with no dialog to answer. The test-control socket reports that as the reason code `failed` (UI-4).
    const off = await testControl<{ requestId: string }>(socket, 'chat-write.begin', { name: 'run_routine', input: { id: offId }, expectRefusal: true })
    await expect(finish(off.requestId)).rejects.toThrow('failed')
    await expect(page.getByRole('dialog', { name: /wants to run a routine/ })).toBeHidden()

    const denied = await begin('run_routine', { id })
    const dialog = page.getByRole('dialog', { name: /wants to run a routine/ })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(name)
    await expect(dialog).toContainText('Runs this routine now and writes its report.')
    await expect(dialog).toContainText("Writes from this schedule's runs are refused.")
    // What the person approves is never cut off: it wraps inside the dialog's own frame.
    const overflow = await dialog.locator('pre').evaluate((pre) => {
      const body = pre.closest('.popup-body')
      return (body ? body.scrollWidth - body.clientWidth : 1) + Math.max(0, pre.getBoundingClientRect().right - (body?.getBoundingClientRect().right ?? 0))
    })
    expect(overflow).toBeLessThanOrEqual(0)
    await page.screenshot({ path: testInfo.outputPath('run-routine-dialog.png') })
    await decideWhenArmed(/wants to run a routine/, 'Deny')
    expect((await finish(denied.requestId)).approvalId).toBe('')
    expect(reports()).toEqual([])

    const approved = await begin('run_routine', { id })
    await expect(dialog).toBeVisible()
    await decideWhenArmed(/wants to run a routine/, 'Approve')
    const ran = await finish(approved.requestId)
    expect(ran.approvalId.length).toBeGreaterThan(0)
    await expect.poll(() => reports().length, { timeout: 60_000 }).toBe(1)

    // The grant was spent on that run: the next one asks again.
    await begin('run_routine', { id })
    await expect(dialog).toBeVisible()
    expect(reports().length).toBe(1)
  } finally {
    await app.close()
  }
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})
