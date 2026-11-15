import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodingAgentSignInStatus } from '../domain/codingAgentSignIn'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { CodingAgentsSettings } from './CodingAgentsSettings'

const signedOut: CodingAgentSignInStatus[] = [
  { agent: 'claude-code', state: 'signed-out', tokenSaved: false },
  { agent: 'copilot', state: 'signed-in', via: 'cli', account: 'octocat', tokenSaved: false },
  { agent: 'codex', state: 'unknown', tokenSaved: false },
]

function mockSignInApi(statuses: CodingAgentSignInStatus[][], overrides: Record<string, unknown> = {}) {
  let answer = 0
  const api = {
    codingAgentSignInStatus: vi.fn(async () => statuses[Math.min(answer++, statuses.length - 1)] ?? []),
    codingAgentSignIn: vi.fn(async (_agent: string) => ({ ok: true as const, next: 'code' as const })),
    codingAgentSignInCode: vi.fn(async (_code: string) => ({ ok: true as const })),
    codingAgentCancelSignIn: vi.fn(async () => ({ ok: true as const })),
    codingAgentSaveSignInToken: vi.fn(async (_agent: string, _token: string) => ({ ok: true as const })),
    codingAgentSignOut: vi.fn(async (_agent: string) => ({ ok: true as const })),
    ...overrides,
  }
  initPlatformApi(testPlatformApi(api))
  return api
}

afterEach(() => { initPlatformApi(null as never) })

describe('CodingAgentsSettings', () => {
  it('shows one row per agent with its state', async () => {
    mockSignInApi([signedOut])
    render(<CodingAgentsSettings />)
    const claude = await screen.findByRole('listitem', { name: 'Claude Code' })
    expect(within(claude).getByText('Signed out')).toBeInTheDocument()
    expect(within(screen.getByRole('listitem', { name: 'GitHub Copilot' })).getByText('Signed in as octocat')).toBeInTheDocument()
    const codex = screen.getByRole('listitem', { name: 'OpenAI Codex' })
    expect(within(codex).getByText('Unknown')).toBeInTheDocument()
    expect(within(codex).getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
  })

  it('signs Claude Code in with the code from the browser, and the row then reads signed in', async () => {
    const api = mockSignInApi([signedOut, [{ agent: 'claude-code', state: 'signed-in', via: 'poutine', tokenSaved: true }, signedOut[1]!, signedOut[2]!]])
    render(<CodingAgentsSettings />)
    const claude = await screen.findByRole('listitem', { name: 'Claude Code' })
    fireEvent.click(within(claude).getByRole('button', { name: 'Sign in' }))
    const code = await within(claude).findByRole('textbox', { name: 'Paste the code from the browser' })
    expect(api.codingAgentSignIn).toHaveBeenCalledWith('claude-code')
    fireEvent.change(code, { target: { value: 'abc#123' } })
    fireEvent.click(within(claude).getByRole('button', { name: 'Submit code' }))
    await waitFor(() => expect(api.codingAgentSignInCode).toHaveBeenCalledWith('abc#123'))
    expect(await within(claude).findByText('Signed in with a token saved in Poutine')).toBeInTheDocument()
    expect(within(claude).queryByRole('textbox', { name: 'Paste the code from the browser' })).toBeNull()
    expect(within(claude).getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })

  it('cancels a Claude sign-in, and pastes a token instead', async () => {
    const api = mockSignInApi([signedOut])
    render(<CodingAgentsSettings />)
    const claude = await screen.findByRole('listitem', { name: 'Claude Code' })
    fireEvent.click(within(claude).getByRole('button', { name: 'Sign in' }))
    await within(claude).findByRole('textbox', { name: 'Paste the code from the browser' })
    fireEvent.click(within(claude).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(api.codingAgentCancelSignIn).toHaveBeenCalled())
    fireEvent.click(await within(claude).findByRole('button', { name: 'Paste a token' }))
    const field = within(claude).getByLabelText('Claude Code token')
    expect(field).toHaveAttribute('type', 'password')
    fireEvent.change(field, { target: { value: 'sk-ant-oat01-pasted' } })
    fireEvent.click(within(claude).getByRole('button', { name: 'Save token' }))
    await waitFor(() => expect(api.codingAgentSaveSignInToken).toHaveBeenCalledWith('claude-code', 'sk-ant-oat01-pasted'))
    expect(await within(claude).findByText('Token saved.')).toBeInTheDocument()
    expect(field).toHaveValue('')
  })

  it('saves a GitHub token for Copilot, shows main\'s refusal, and removes a saved one', async () => {
    const saved: CodingAgentSignInStatus[] = [signedOut[0]!, { agent: 'copilot', state: 'signed-in', via: 'poutine', account: 'octocat', tokenSaved: true }, signedOut[2]!]
    const api = mockSignInApi([saved], {
      codingAgentSaveSignInToken: vi.fn(async () => { throw new Error('This is not a GitHub token.') }),
    })
    render(<CodingAgentsSettings />)
    const copilot = await screen.findByRole('listitem', { name: 'GitHub Copilot' })
    expect(within(copilot).queryByRole('button', { name: 'Sign in' })).toBeNull()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    fireEvent.click(within(copilot).getByRole('button', { name: 'Get a token' }))
    expect(open).toHaveBeenCalledWith('https://github.com/settings/personal-access-tokens/new', '_blank', 'noopener,noreferrer')
    open.mockRestore()
    fireEvent.change(within(copilot).getByLabelText('GitHub token'), { target: { value: 'bad token' } })
    fireEvent.click(within(copilot).getByRole('button', { name: 'Save token' }))
    expect(await within(copilot).findByText('This is not a GitHub token.')).toBeInTheDocument()
    fireEvent.click(within(copilot).getByRole('button', { name: 'Remove token' }))
    await waitFor(() => expect(api.codingAgentSignOut).toHaveBeenCalledWith('copilot'))
  })

  it('renders nothing without the bridge', () => {
    initPlatformApi(testPlatformApi({}))
    const { container } = render(<CodingAgentsSettings />)
    expect(container).toBeEmptyDOMElement()
  })
})
