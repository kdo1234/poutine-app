import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'vitest'
import { clickLastEnabledButton, findLatestWorkspaceGroup } from '../test/appTestUtils'

export async function openNewTaskPanel(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
  await user.click(screen.getByRole('button', { name: /^tasks$/i }))
  await clickLastEnabledButton(user, /new task/i)
  return findLatestWorkspaceGroup()
}
