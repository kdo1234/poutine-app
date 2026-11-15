import { describe, expect, it } from 'vitest'
import { renderVaultFileFormat, replaceVaultFileFormat, vaultFileFormatBegin, vaultFileFormatEnd } from './vaultFileFormatDoc.mjs'

const field = (key, type, extra = {}) => ({ key, label: key, type, ui: { control: 'text', order: 0 }, ...extra })

describe('the generated Vault file format tables (D12)', () => {
  it('lists each kind by name with its file, format and fields, a Markdown body left to the text', () => {
    const block = renderVaultFileFormat([
      { kind: 'task', format: 'poutine.task.v1', vaultDirectory: 'task', fileExtension: 'toml', fields: [field('id', 'id', { required: true }), field('status', 'enum', { enumValues: ['open', 'done'] }), field('projectId', 'id', { references: 'project' })] },
      { kind: 'note', format: 'poutine.note.v1', vaultDirectory: 'note', fileExtension: 'md', bodyField: 'body', fields: [field('id', 'id', { required: true }), field('body', 'text'), field('a|b', 'string')] },
    ])
    expect(block.startsWith(vaultFileFormatBegin)).toBe(true)
    expect(block.endsWith(vaultFileFormatEnd)).toBe(true)
    expect(block.indexOf('#### note')).toBeLessThan(block.indexOf('#### task'))
    expect(block).toContain('`note/<id>.md`: TOML frontmatter between `+++` lines, then the `body` as Markdown; `format = "poutine.note.v1"`.')
    expect(block).not.toContain('| `body` |')
    expect(block).toContain('| `status` | one of `open`, `done` |  | status |')
    expect(block).toContain('| `projectId` | id (project) |  | projectId |')
    expect(block).toContain('| `id` | id | yes | id |')
    expect(block).toContain('a\\|b')
  })

  it('replaces only what is between the markers, and refuses a guide without them', () => {
    const guide = `# Guide\n\nRules.\n\n${vaultFileFormatBegin}\nold\n${vaultFileFormatEnd}\n\n## Next\n`
    expect(replaceVaultFileFormat(guide, `${vaultFileFormatBegin}\nnew\n${vaultFileFormatEnd}`)).toBe(`# Guide\n\nRules.\n\n${vaultFileFormatBegin}\nnew\n${vaultFileFormatEnd}\n\n## Next\n`)
    expect(() => replaceVaultFileFormat('# Guide\n', 'x')).toThrow('no vault-file-format markers')
  })
})
