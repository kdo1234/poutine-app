import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderEvalBulletList } from './taskEvalHelpers'

describe('renderEvalBulletList', () => {
  afterEach(() => vi.restoreAllMocks())

  it('renders repeated identical lines without duplicate-key warnings', () => {
    // A model-comparison result can carry the same timeout message as both a note and a validation issue.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(renderEvalBulletList(['qwen3.6:27b timed out after 5m 00s.', 'qwen3.6:27b timed out after 5m 00s.', ['Status', 'failed']]))

    expect(screen.getAllByText('qwen3.6:27b timed out after 5m 00s.')).toHaveLength(2)
    expect(errorSpy.mock.calls.filter((call) => String(call[0]).includes('same key'))).toEqual([])
  })
})
