import { describe, expect, it } from 'vitest'
import kindsJson from '../../kinds/kinds.generated.json' with { type: 'json' }

import { objectKinds } from '../domain/objectKindConfig'
import { kindPanels, objectKindPanelComponent } from './kindPanels.generated'

describe('kindPanels (generated from [code] panel)', () => {
  it('every kind resolves a panel component', () => {
    const declared = kindsJson.kinds as Record<string, { kindPolicy?: { code?: { panel?: string } } }>
    for (const kind of objectKinds) {
      const component = objectKindPanelComponent(kind)
      expect(component, kind).toBeTruthy()
      if (!declared[kind]?.kindPolicy?.code?.panel) expect(component.name, kind).toBe('GenericSchemaObjectPanel')
    }
    expect(Object.keys(kindPanels).sort()).toEqual([...objectKinds].sort())
  })
})
