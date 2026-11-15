import { afterEach, beforeEach, vi } from 'vitest'
import { clearObjectBases } from '../services/vaultObjectBaseRevisions'
import { ASYNC_UTIL_TIMEOUT_MS } from './asyncUtilTimeout'
import { installNetworkGuard } from './networkGuard'

export { ASYNC_UTIL_TIMEOUT_MS }

// The DOM half (Testing Library, jest-dom matchers, DOM stubs) loads only where there is a DOM.
// A file that runs in the node environment (`// @vitest-environment node`) skips it.
if (typeof document !== 'undefined') await import('./domSetup')

// AI10: an unmocked fetch throws `Unmocked network call: <url>` (src/test/networkGuard.ts).
installNetworkGuard()

// Every test runs as one device, so a chat it starts or seeds (the vault factory stamps `device_test`) is its own.
// Imported when the hook runs, after the test file's vi.mock calls.
beforeEach(async () => {
  const chatVault = await import('../services/chatVault')
  try {
    chatVault.setChatDeviceIdentity({ id: 'device_test', name: 'Test Mac' })
  } catch {
    // A test that mocks chatVault with a partial factory has no chat device to set: vitest throws on the missing export.
  }
})

// Workspace and object panels are lazy chunks in the app (U5 startup budget). Whole-app
// tests assert synchronously after opening a panel, so any test file that imports the lazy
// panel registries gets every chunk preloaded; `preloadableLazy` then mounts them
// synchronously. Real lazy loading is covered by preloadableLazy.test.tsx and the
// Playwright/Electron e2e suites.
vi.mock(import('../components/lazyPanels'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadAllWorkspacePanels()
  return actual
})
vi.mock(import('../components/lazyObjectPanels'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadAllObjectPanels()
  return actual
})

vi.mock(import('../components/lazyFieldInputs'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadFieldInputs()
  return actual
})

vi.mock(import('../components/lazyListViews'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadListViews()
  return actual
})

vi.mock(import('../app/lazyTaskEval'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadTaskEvalRuntime()
  return actual
})

vi.mock(import('../components/assistantRuntimeReady'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadAssistantRuntime()
  return actual
})
vi.mock(import('../components/lazyChatChromePreload'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadChatChrome()
  return actual
})

vi.mock(import('../components/lazyOverlays'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadShellOverlays()
  return actual
})

vi.mock(import('../app/useAssistantChat'), async (importOriginal) => {
  const actual = await importOriginal()
  await actual.preloadAssistantChatAdapter()
  return actual
})

// Compare-before-write base revisions are module state keyed by file path; tests
// reuse paths like /vault/task/…, so reset them between tests.
afterEach(() => {
  clearObjectBases()
})
