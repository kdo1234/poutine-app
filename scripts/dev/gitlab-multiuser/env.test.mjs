import { describe, expect, it } from 'vitest'
import { people, provisionRuby, vaults } from './env.mjs'

describe('gitlab-multiuser env (docs/gitlab-multi-user-test-plan.md)', () => {
  it('provisions the plan\'s seven vaults: one shared by all, three by two, three private', () => {
    const sizes = Object.values(vaults).map((members) => members.length).sort()
    expect(sizes).toEqual([1, 1, 1, 2, 2, 2, 3])
    for (const members of Object.values(vaults)) for (const name of members) expect(people).toContain(name)
    for (const name of people) expect(vaults[`${name}-solo`]).toEqual([name])
  })

  it('makes private projects with main protected against force pushes, and non-admin tokens', () => {
    const ruby = provisionRuby()
    expect(ruby).toContain('Gitlab::VisibilityLevel::PRIVATE')
    expect(ruby).toContain("protected_branches.create!(name: 'main', allow_force_push: false")
    expect(ruby).toContain('scopes: [:api, :write_repository]')
    expect(ruby).not.toContain('admin: true')
  })
})
