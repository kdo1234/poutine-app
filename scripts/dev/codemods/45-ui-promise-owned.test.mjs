import { describe, expect, it } from 'vitest'
import { ownFile, specifierFor } from './45-ui-promise-owned.mjs'
import { unownedUiPromiseThens } from '../../lib/uiPromiseOwned.mjs'

describe('ui-promise-owned codemod', () => {
  it('catches an escaping void then and leaves an owned one', () => {
    const source = [
      "import { closeWorkspacePanel } from '../app/panelLifecycle'",
      'export function go(work: Promise<number>) {',
      '  void work().then((value) => { use(value) })',
      '  void work().then((value) => use(value), () => undefined)',
      '}',
    ].join('\n')
    const next = ownFile(source, 'src/components/A.tsx')
    expect(unownedUiPromiseThens(next, 'tsx')).toBe(0)
    expect(next).toContain(".catch((error: unknown) => reportUiPromiseFailure(error))")
    expect(next).toContain("import { reportUiPromiseFailure } from '../app/appNoticeStore'")
    expect(next).toContain('void work().then((value) => use(value), () => undefined)')
  })

  it('logs a best-effort chain and skips a hand-owned file', () => {
    const source = 'void import("../platform/capacitorPlatformApi").then(() => undefined)\n'
    const next = ownFile(source, 'src/components/AssistantChatChrome.tsx')
    expect(next).toContain('logUiPromiseFailure(error)')
    expect(ownFile('void settled.then(() => pending.delete(settled))\n', 'src/app/pendingSaves.ts')).not.toContain('.catch')
  })

  it('a finally still escapes until a catch follows it', () => {
    const source = 'void work().then(() => undefined).finally(() => done())\n'
    expect(unownedUiPromiseThens(source, 'ts')).toBe(1)
    expect(unownedUiPromiseThens(ownFile(source, 'src/app/panelFind.tsx'), 'ts')).toBe(0)
  })

  it('adds the name to a multiline value import and not a type import', () => {
    const source = [
      'import {',
      '  closeWorkspacePanel,',
      "} from '../app/appNoticeStore'",
      "import type { AppNotice } from '../app/appNoticeStore'",
      'void work().then(() => undefined)',
      '',
    ].join('\n')
    const next = ownFile(source, 'src/components/A.tsx')
    expect(next).toContain('closeWorkspacePanel,\n  reportUiPromiseFailure')
    expect(next.match(/import type \{ AppNotice \}/u)).toHaveLength(1)
    expect(next.match(/from '\.\.\/app\/appNoticeStore'/gu)).toHaveLength(2)
  })

  it('names the notice store relative to the file', () => {
    expect(specifierFor('src/app/panelFind.tsx')).toBe('./appNoticeStore')
    expect(specifierFor('src/components/panels/BrowserPanel.tsx')).toBe('../../app/appNoticeStore')
    expect(specifierFor('src/learn/listening/useListeningSession.ts')).toBe('../../app/appNoticeStore')
  })
})
