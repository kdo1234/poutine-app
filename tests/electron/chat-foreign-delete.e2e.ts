import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { clickListRowTitle, launchWithControlSocket, listRowButton, realProfileWrites, removeTempRoot, testControl } from './electronHarness'

const chatId = 'chat_261101_120000_0f0f'

// A chat another device started is written only there. The vault holds such a chat; deleting it
// asks a confirm that names the device (its device is not paired in this fresh profile).
test('a chat another device started is deleted only after a confirm that names that device', async () => {
  let { app } = await launchWithControlSocket()
  const root = app.root
  try {
    const vault = app.vaultPath!
    await app.close()
    mkdirSync(join(vault, 'chat'), { recursive: true })
    const stamp = '2026-11-01T12:00:00.000Z'
    writeFileSync(join(vault, 'chat', `${chatId}.json`), `${JSON.stringify({ format: 'poutine.chat.v1', id: chatId, title: 'Foreign chat', pinned: false, createdAt: stamp, updatedAt: stamp, startedOnDeviceId: 'device_elsewhere', startedOnDeviceName: 'Other Mac', messages: [] }, null, 2)}\n`)
    const relaunched = await launchWithControlSocket({ root })
    app = relaunched.app
    const socket = relaunched.socket
    await app.page.getByRole('button', { name: 'Chats', exact: true }).click()
    const row = listRowButton(app.page, /^Foreign chat/u)
    await expect(row).toBeVisible()
    // The harness answers the one native confirm "Delete": the device-naming one.
    await testControl(socket, 'native-dialog.answer-message-box', { button: 'Delete' })
    await clickListRowTitle(row, { button: 'right' })
    await app.page.getByRole('menu').getByRole('menuitem', { name: 'Delete' }).click()
    await expect(row).toBeHidden()
    expect(existsSync(join(vault, 'chat', `${chatId}.json`))).toBe(false)
  } finally {
    await app.close()
    expect(realProfileWrites(app)).toEqual([])
    removeTempRoot(app)
  }
})
