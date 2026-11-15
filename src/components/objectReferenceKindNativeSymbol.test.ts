import { describe, expect, it } from 'vitest'
import { objectKindNativeSymbol } from '../domain/objectKindConfig'
import { objectReferenceKindNativeSymbol } from './objectReferenceKindNativeSymbol'

describe('objectReferenceKindNativeSymbol', () => {
  it('gives chats and days their own symbols and every object kind its kind symbol', () => {
    expect(objectReferenceKindNativeSymbol('chat')).toBe('message')
    expect(objectReferenceKindNativeSymbol('day')).toBe('calendar')
    expect(objectReferenceKindNativeSymbol('task')).toBe(objectKindNativeSymbol('task'))
  })
})
