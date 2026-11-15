import { describe, expect, it } from 'vitest'
import { mlxChatProvider } from './mlxChatProvider'

describe('mlxChatProvider', () => {
  it('answers for mlx and is local', () => {
    expect(mlxChatProvider.kinds).toEqual(['mlx'])
    expect(mlxChatProvider.local).toBe(true)
  })
})
