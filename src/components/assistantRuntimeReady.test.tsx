import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { AssistantRuntimeReadyContext, useAssistantRuntimeReady } from './assistantRuntimeReady'

describe('useAssistantRuntimeReady', () => {
  it('is false until a provider says the runtime is ready', () => {
    expect(renderHook(() => useAssistantRuntimeReady()).result.current).toBe(false)
    const wrapper = ({ children }: { children: ReactNode }) => <AssistantRuntimeReadyContext.Provider value>{children}</AssistantRuntimeReadyContext.Provider>
    expect(renderHook(() => useAssistantRuntimeReady(), { wrapper }).result.current).toBe(true)
  })
})
