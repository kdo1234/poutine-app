import { describe, expect, it } from 'vitest'
import { rewriteMenuPopovers } from './77-action-menu.mjs'

describe('77 action-menu codemod', () => {
  it('turns a role="menu" popover into ActionMenu, drops the role and swaps the import', () => {
    const source = [
      "import { useState } from 'react'",
      "import { AnchoredPopover } from './AnchoredPopover'",
      "import { MenuItem } from './FormAtoms'",
      '',
      'export function Menu() {',
      '  return (',
      '    <AnchoredPopover',
      '      className="chat-context-menu"',
      '      role="menu"',
      '      onDismiss={close}',
      '    >',
      '      <MenuItem onClick={run}>Open</MenuItem>',
      '    </AnchoredPopover>',
      '  )',
      '}',
    ].join('\n')
    const { text, count } = rewriteMenuPopovers(source, 'src/components/Menu.tsx')
    expect(count).toBe(1)
    expect(text).not.toMatch(/AnchoredPopover|role="menu"/)
    expect(text).toContain("import { ActionMenu } from './ActionMenu'")
    expect(text).toContain('    <ActionMenu\n      className="chat-context-menu"\n      onDismiss={close}\n    >')
    expect(text).toContain('    </ActionMenu>')
  })

  it('leaves a dialog popover and its import alone', () => {
    const source = "import { AnchoredPopover } from './AnchoredPopover'\nconst a = <AnchoredPopover role=\"dialog\">x</AnchoredPopover>\n"
    expect(rewriteMenuPopovers(source, 'src/components/Dialog.tsx')).toEqual({ text: source, count: 0 })
  })

  it('keeps the AnchoredPopover import while another popover uses it', () => {
    const source = "import { AnchoredPopover } from './AnchoredPopover'\nconst a = <><AnchoredPopover role=\"menu\">x</AnchoredPopover><AnchoredPopover role=\"dialog\">y</AnchoredPopover></>\n"
    const { text } = rewriteMenuPopovers(source, 'src/app/Two.tsx')
    expect(text).toContain("import { AnchoredPopover } from './AnchoredPopover'")
    expect(text).toContain("import { ActionMenu } from '../components/ActionMenu'")
    expect(text).toContain('<ActionMenu>x</ActionMenu><AnchoredPopover role="dialog">')
  })
})
