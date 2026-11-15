import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { chatContextDedicatedIdKeys, chatContextExcerptKeyForKind, chatContextForObject, repositoryToVaultChat, type VaultChatContext } from './chatVault'

const model = { provider: 'ollama', model: 'llama3' } as const

function persisted(context: VaultChatContext) {
  return repositoryToVaultChat('chat_1', { headId: null, messages: [] }, { context }).context
}

describe('chatContextForObject', () => {
  it.each(objectKinds)('keeps a %s as that object, never as a chat id', (kind) => {
    const id = `${kind}_123`
    const context = chatContextForObject(kind, id, model)

    expect(context.chatId).toBeUndefined()
    const dedicatedKey = `${kind}Id`
    if ((chatContextDedicatedIdKeys as readonly string[]).includes(dedicatedKey)) {
      expect(context).toMatchObject({ [dedicatedKey]: id })
      expect(context.objectKind).toBeUndefined()
    } else {
      expect(context).toMatchObject({ objectKind: kind, objectId: id })
    }

    // The context survives the vault round trip and still names the object.
    const saved = persisted(context)
    expect(saved).toMatchObject(dedicatedKey in context ? { [dedicatedKey]: id } : { objectKind: kind, objectId: id })
  })

  it('maps chats, days and note excerpts to their dedicated slots', () => {
    expect(chatContextForObject('chat', 'chat_9', model)).toMatchObject({ chatId: 'chat_9' })
    expect(chatContextForObject('day', '2026-10-12', model)).toMatchObject({ date: '2026-10-12' })
    expect(chatContextForObject('note', 'note_1', model, '  quoted  ')).toMatchObject({ noteId: 'note_1', noteExcerpt: 'quoted' })
  })

  it('carries a selection excerpt only for a kind whose descriptor names an excerpt field (KIND-2)', () => {
    expect(chatContextExcerptKeyForKind('note')).toBe('noteExcerpt')
    expect(chatContextExcerptKeyForKind('task')).toBeUndefined()
    expect(chatContextForObject('task', 'task_1', model, 'quoted')).not.toHaveProperty('noteExcerpt')
  })

  it('drops an unknown object kind from a persisted context', () => {
    expect(persisted({ objectKind: 'nope' as never, objectId: 'x_1' })?.objectKind).toBeUndefined()
  })
})
