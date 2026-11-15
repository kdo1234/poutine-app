import { describe, expect, it } from 'vitest'
import { findHandlerLeaks, registeredHandlers } from './action-handler-leaks.mjs'

const REG = 'src/app/AppShellInner.tsx'
const registration = `
registerObjectActions(navActions, { open: (r) => openObjectHandler(r), deleteNow: deleteObjectWithoutConfirm, markTaskDone: comp.markDone })
registerShellActions(navActions, { 'shell.run-command': ({ command }) => runAppCommand(command), 'shell.noop': () => { return } })
`

describe('registeredHandlers', () => {
  it('maps a registered key to the symbol it gives: identifier, dotted path or arrow callee', () => {
    const { map } = registeredHandlers(registration, REG)
    expect([...map.entries()]).toEqual([['openObjectHandler', 'open'], ['deleteObjectWithoutConfirm', 'deleteNow'], ['comp.markDone', 'markTaskDone'], ['runAppCommand', 'shell.run-command']])
  })
  it('reads no symbol from an arrow with an inline body', () => {
    expect(registeredHandlers('registerXActions(r, { k: () => a + b })', REG).map.size).toBe(0)
  })
})

const decl = 'export const runAppCommand = (c) => c\nexport const deleteObjectWithoutConfirm = () => 1\nexport const comp = { markDone: () => 1 }\nexport const openObjectHandler = () => 1\n'
const files = (other) => [{ name: REG, source: decl + registration }, { name: 'src/app/Other.tsx', source: other }]
const scan = (other) => findHandlerLeaks(files(other), REG)
const imp = "import { runAppCommand, deleteObjectWithoutConfirm, comp } from './AppShellInner'\n"

describe('findHandlerLeaks', () => {
  it('flags the real registered handler passed as a JSX prop', () => {
    expect(scan(imp + 'export const a = <Panel onOpen={runAppCommand} />')).toMatchObject([{ symbol: 'runAppCommand', id: 'shell.run-command', where: 'prop' }])
  })
  it('flags the real handler as a bag key value, shorthand or dotted', () => {
    expect(scan(imp + 'export const f = { deleteObjectWithoutConfirm, mark: comp.markDone }').map((l) => l.symbol)).toEqual(['deleteObjectWithoutConfirm', 'comp.markDone'])
  })
  it('does not flag a same-named local of another file', () => {
    expect(scan('const runAppCommand = () => 2\nexport const a = <Panel onOpen={runAppCommand} />\nexport const f = { runAppCommand }')).toEqual([])
  })
  it('allows a callback built by shellCallbacks', () => {
    expect(scan(imp + 'const cb = shellCallbacks(actions)\nexport const f = { runAppCommand: cb.runAppCommand }\nexport const a = <P onRun={cb.runAppCommand} />')).toEqual([])
  })
  it('does not flag the registration call itself', () => {
    expect(scan('export {}')).toEqual([])
  })
})
