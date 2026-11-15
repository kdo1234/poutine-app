import { describe, expect, it } from 'vitest'
import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }
import { objectSchemas } from './objectSchemas'
import { objectListSectionConfigs, relatedObjectListEmptyLabel } from './objectListConfig'
import { generatedNavigationRegistry, generatedRuleDefinitions } from './poutineRules'
import { chatStorageConfig, normalObjectStorageConfigs } from './objectStorage'
import { chatContextMenuActions, recordFacts } from './kindData'
import { isObjectKind, objectKindForId } from './objectKindConfig'

describe('kind data views', () => {
  it('has no attachment kind: a file is a source (SRC-U9)', () => {
    expect(Object.keys(kindsJson.kinds)).not.toContain('attachment')
    expect(Object.keys(objectSchemas)).not.toContain('attachment')
    expect(isObjectKind('attachment')).toBe(false)
    expect(objectKindForId('attachment_abc12345')).toBeNull()
    expect(objectListSectionConfigs.map((section) => section.kind)).not.toContain('attachment')
  })

  it("keeps today's kind order", () => {
    expect(Object.keys(objectSchemas)).toEqual(Object.keys(kindsJson.kinds))
  })

  it('gives every text field its ui keys', () => {
    for (const schema of Object.values(objectSchemas)) {
      for (const field of schema.fields) {
        expect('lineMode' in field.ui).toBe(true)
        expect('placeholder' in field.ui).toBe(true)
      }
    }
  })

  it('builds a working id pattern', () => {
    expect(normalObjectStorageConfigs.task.idPattern.test('task_abc')).toBe(true)
    expect(normalObjectStorageConfigs.task.idPattern.test('note_abc')).toBe(false)
  })

  it("learnday's section label is its plural label", () => {
    const config = objectListSectionConfigs.find((entry) => entry.kind === 'learnday')
    expect(config).toMatchObject({ label: 'Learn days', emptyLabel: 'No learn days', filteredEmptyLabel: 'No learn days match' })
  })

  it('the two empty-text tables agree', () => {
    for (const config of objectListSectionConfigs) expect(config.emptyLabel).toBe(relatedObjectListEmptyLabel(config.kind, false))
  })

  it('a kind with no pills has no preview entry', () => {
    expect('source' in generatedRuleDefinitions.previewMetadata).toBe(false)
  })

  it('chats stays in navigation first', () => {
    expect(Object.keys(generatedNavigationRegistry.objects)[0]).toBe('chats')
  })

  it("chat's storage facts equal the descriptor", () => {
    const chat = recordFacts.chat
    expect([chatStorageConfig.directory, chatStorageConfig.idPrefix]).toEqual([chat.directory, chat.idPrefix])
    expect([chatStorageConfig.metadataExtension, chatStorageConfig.messagesExtension]).toEqual(chat.extensions)
  })

  it("chat isn't an object kind", () => {
    expect(isObjectKind('chat')).toBe(false)
    expect(Object.keys(objectSchemas)).not.toContain('chat')
  })

  it("chat's menu", () => {
    expect(chatContextMenuActions()).toEqual(['open', 'pin', 'archive', 'chat', 'delete'])
  })
})
