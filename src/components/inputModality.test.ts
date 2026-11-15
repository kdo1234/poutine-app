import { fireEvent } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { lastInputWasKey } from './inputModality'

describe('inputModality', () => {
  it('publishes the last input on the document element for CSS', () => {
    expect(document.documentElement.dataset.input).toBe('pointer')
    fireEvent.keyDown(document.body, { key: 'Tab' })
    expect(document.documentElement.dataset.input).toBe('key')
    expect(lastInputWasKey()).toBe(true)
    fireEvent.pointerDown(document.body)
    expect(document.documentElement.dataset.input).toBe('pointer')
    expect(lastInputWasKey()).toBe(false)
  })
})
