import { expect, it } from 'vitest'
import { isSocketDialAllowed } from '../../src/test/socketGuard'
import { defaultDownloadHosts } from '../components/componentSources'
import { allowSandboxRuntimeDownload } from './sandboxTestRuntime'

it('refuses the runtime download hosts until the fixture opts in, and only those hosts', () => {
  for (const host of defaultDownloadHosts) expect(isSocketDialAllowed(host, 443)).toBe(false)
  allowSandboxRuntimeDownload()
  for (const host of defaultDownloadHosts) expect(isSocketDialAllowed(host, 443)).toBe(true)
  expect(isSocketDialAllowed('example.com', 443)).toBe(false)
})

it('does not carry the opt-in into the next test', () => {
  expect(isSocketDialAllowed('github.com', 443)).toBe(false)
})
