import { screen, waitFor } from '@testing-library/react'
import { expect } from 'vitest'

export async function expectSelectedTab(name: RegExp) {
  await waitFor(() => expect(
    screen.getAllByRole('tab', { name }).some((tab) => tab.getAttribute('aria-selected') === 'true'),
  ).toBe(true))
}
