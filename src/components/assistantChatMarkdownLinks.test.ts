import { describe, expect, it } from 'vitest'
import { chatMarkdownUrlTransform } from './assistantChatMarkdownLinks'

describe('chatMarkdownUrlTransform', () => {
  it('keeps web, mail and app object links and empties everything else', () => {
    expect(chatMarkdownUrlTransform('https://example.com/a')).toBe('https://example.com/a')
    expect(chatMarkdownUrlTransform('mailto:a@example.com')).toBe('mailto:a@example.com')
    expect(chatMarkdownUrlTransform('javascript:alert(1)')).toBe('')
    expect(chatMarkdownUrlTransform('data:text/html,x')).toBe('')
    expect(chatMarkdownUrlTransform('../relative')).toBe('')
  })
})
