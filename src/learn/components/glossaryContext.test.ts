import { createElement, useContext } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GlossaryContext, type GlossaryLookup } from './glossaryContext'

function Probe() {
  const lookup = useContext(GlossaryContext)
  return createElement('span', null, lookup ? `terms:${lookup.entries.size}` : 'none')
}

describe('GlossaryContext', () => {
  it('is empty by default and carries the lookup a provider gives', () => {
    expect(renderToStaticMarkup(createElement(Probe))).toContain('none')
    const lookup: GlossaryLookup = { entries: new Map(), titleFor: () => undefined }
    expect(renderToStaticMarkup(createElement(GlossaryContext.Provider, { value: lookup }, createElement(Probe)))).toContain('terms:0')
  })
})
