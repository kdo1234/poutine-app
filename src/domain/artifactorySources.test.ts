import { describe, expect, it } from 'vitest'
import { artifactoryBase, artifactorySources } from './artifactorySources'

describe('Fill from Artifactory', () => {
  it('builds every source URL from one base URL and the repository keys', () => {
    expect(artifactorySources('https://acme.jfrog.io/artifactory/', { npm: 'npm-remote', pypi: 'pypi-remote', huggingface: 'hf-remote', generic: 'github-remote' })).toEqual([
      { ecosystem: 'npm', url: 'https://acme.jfrog.io/artifactory/api/npm/npm-remote' },
      { ecosystem: 'pypi', url: 'https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple' },
      { ecosystem: 'huggingface', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote' },
      { ecosystem: 'generic', url: 'https://acme.jfrog.io/artifactory/github-remote' },
    ])
  })

  it('adds /artifactory to a bare host, leaves empty keys alone, and refuses http or odd keys', () => {
    expect(artifactoryBase('https://repo.example.com').toString()).toBe('https://repo.example.com/artifactory')
    expect(artifactorySources('https://repo.example.com', { huggingface: ' huggingfaceml ', npm: '' })).toEqual([
      { ecosystem: 'huggingface', url: 'https://repo.example.com/artifactory/api/huggingfaceml/huggingfaceml' },
    ])
    expect(() => artifactorySources('http://repo.example.com', { npm: 'npm' })).toThrow(/https/)
    expect(() => artifactorySources('https://repo.example.com', { npm: '../x' })).toThrow(/repository key/)
  })
})
