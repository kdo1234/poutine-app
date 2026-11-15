import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { clickListRowTitle, launchWithControlSocket, listRowButton, realProfileWrites, removeTempRoot, testControl } from './electronHarness'

const chatId = 'chat_261101_130000_0e0e'
const stamp = '2026-11-01T13:00:00.000Z'

const message = (id: string, role: 'user' | 'assistant', text: string, parent: string | null) => ({
  id, role, content: [{ type: 'text', text }], createdAt: stamp, parent_message_id: parent, metadata: { custom: {} }, status: { type: 'complete', reason: 'stop' },
})

// The lock UI: a chat another device started opens read-only with a banner; Continue on this device makes a copy this
// device owns, the original keeps its bytes, and deleting the original leaves the copy whole.
test('a chat another device started is read-only, and Continue on this device copies it', async () => {
  let { app } = await launchWithControlSocket()
  const root = app.root
  try {
    const vault = app.vaultPath!
    await app.close()
    mkdirSync(join(vault, 'chat'), { recursive: true })
    const jsonPath = join(vault, 'chat', `${chatId}.json`)
    const jsonlPath = join(vault, 'chat', `${chatId}.jsonl`)
    writeFileSync(jsonPath, `${JSON.stringify({
      format: 'poutine.chat.v1', id: chatId, title: 'Foreign chat', pinned: false, createdAt: stamp, updatedAt: stamp,
      startedOnDeviceId: 'device_other', startedOnDeviceName: 'Old iPhone', messageCount: 2, sentMessageCount: 1, receivedMessageCount: 1,
      currentMessageId: 'msg_00000002', messages: [],
    }, null, 2)}\n`)
    writeFileSync(jsonlPath, `${JSON.stringify(message('msg_00000001', 'user', 'Asked on the old phone', null))}\n${JSON.stringify(message('msg_00000002', 'assistant', 'Answered on the old phone', 'msg_00000001'))}\n`)
    const before = { json: readFileSync(jsonPath, 'utf8'), jsonl: readFileSync(jsonlPath, 'utf8') }
    const relaunched = await launchWithControlSocket({ root })
    app = relaunched.app
    const socket = relaunched.socket
    const page = app.page
    await page.getByRole('button', { name: 'Chats', exact: true }).click()
    const row = listRowButton(page, /^Foreign chat/u)
    await expect(row).toBeVisible()
    await clickListRowTitle(row)
    await expect(page.getByText('Started on Old iPhone. Any reply appears here after Old iPhone syncs.')).toBeVisible()
    await expect(page.getByPlaceholder('Type a message or slash command')).toHaveCount(0)

    await page.getByRole('button', { name: 'Continue on this device' }).click()
    await expect.poll(() => readdirSync(join(vault, 'chat')).filter((name) => name.endsWith('.json') && name !== `${chatId}.json`).length).toBe(1)
    await expect(page.getByPlaceholder('Type a message or slash command')).toBeVisible()
    await expect(page.getByText('Answered on the old phone')).toBeVisible()
    const copies = readdirSync(join(vault, 'chat')).filter((name) => name.endsWith('.json') && name !== `${chatId}.json`)
    expect(copies).toHaveLength(1)
    const copyName = copies[0]!
    const copy = JSON.parse(readFileSync(join(vault, 'chat', copyName), 'utf8')) as { continuedFromChatId?: string; startedOnDeviceId?: string }
    expect(copy.continuedFromChatId).toBe(chatId)
    expect(copy.startedOnDeviceId).not.toBe('device_other')
    expect(readFileSync(jsonPath, 'utf8')).toBe(before.json)
    expect(readFileSync(jsonlPath, 'utf8')).toBe(before.jsonl)

    // Delete the original (the confirm names its device); the copy stays whole.
    await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
    await page.getByRole('button', { name: 'Chats', exact: true }).click()
    // The copy is listed as today's; the original keeps its own day.
    const original = listRowButton(page, /^Foreign chat(?! Today)/u)
    await clickListRowTitle(original, { button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click()
    await expect.poll(() => existsSync(jsonPath)).toBe(false)
    const copyJsonl = readFileSync(join(vault, 'chat', copyName.replace(/\.json$/u, '.jsonl')), 'utf8')
    expect(copyJsonl).toContain('Answered on the old phone')
    expect(existsSync(join(vault, 'chat', copyName))).toBe(true)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
