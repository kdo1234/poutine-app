import { afterEach, describe, expect, it } from 'vitest'
import { attachPanelScrollMemory, forgetPanelScroll, rememberedPanelScroll } from './panelScrollMemory'

function panelRoot() {
  const root = document.createElement('div')
  const body = document.createElement('div')
  body.className = 'screen-scroll'
  root.append(body)
  document.body.append(root)
  return { root, body }
}

describe('panel scroll memory (#16)', () => {
  afterEach(() => { document.body.replaceChildren(); forgetPanelScroll('p:1'); forgetPanelScroll('p:2') })

  it('puts a panel body back where it was left when the panel mounts again, per panel', () => {
    const first = panelRoot()
    const detach = attachPanelScrollMemory(first.root, 'p:1')
    first.body.scrollTop = 240
    first.body.dispatchEvent(new Event('scroll'))
    detach()
    expect(rememberedPanelScroll('p:1')).toBe(240)
    expect(rememberedPanelScroll('p:2')).toBe(0)

    const second = panelRoot()
    attachPanelScrollMemory(second.root, 'p:1')
    expect(second.body.scrollTop).toBe(240)
    const other = panelRoot()
    attachPanelScrollMemory(other.root, 'p:2')
    expect(other.body.scrollTop).toBe(0)
  })
})
