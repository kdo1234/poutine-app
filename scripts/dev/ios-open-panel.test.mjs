import { readFileSync } from 'node:fs'
import { parse } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { panelFixture } from './ios-open-panel.mjs'

const kinds = JSON.parse(readFileSync(new URL('../../kinds/kinds.generated.json', import.meta.url), 'utf8')).kinds
const baseKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])

describe('ios-open-panel panelFixture', () => {
  for (const [kind, entry] of Object.entries(kinds)) {
    it(`${kind}: parses and carries every required field`, () => {
      const fixture = panelFixture(kind, entry)
      const isMarkdown = fixture.path.endsWith('.md')
      const frontmatter = isMarkdown ? fixture.text.split('+++\n')[1] : fixture.text
      const parsed = parse(frontmatter)
      expect(parsed.id).toBe(fixture.id)
      for (const field of entry.schema.fields) {
        if (field.required && !baseKeys.has(field.key)) expect(parsed, field.key).toHaveProperty(field.key)
      }
    })
  }
})
