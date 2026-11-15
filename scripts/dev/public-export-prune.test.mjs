import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs'
import { dropExcludedPaths, dropIndexLines, pruneExport } from './public-export-prune.mjs'

const temp = useTempDirs('public-export-prune-')

describe('public export prune', () => {
  it('drops index lines that link into an excluded path, with or without an anchor, and keeps the rest', () => {
    const readme = ['# Docs', '- [Plan](architecture/other-plan.md): x', '- [Agents](../.claude/agents/a.md): y', '- [Roadmap](product-roadmap.md#order): z', '- [Guide](user-guide.md): kept', 'Plain text'].join('\n')
    const out = dropIndexLines(readme, ['architecture', '.claude/agents', 'docs/product-roadmap.md'].map((x) => (x === 'architecture' ? 'docs/architecture' : x)))
    expect(out).toBe(['# Docs', '- [Guide](user-guide.md): kept', 'Plain text'].join('\n'))
  })

  it('drops excluded paths from a config: keys, list entries and rules whose paths all went', () => {
    const config = { pins: { 'run/a.py': 1, 'src/b.ts': 2 }, files: ['run/a.py', 'src/b.ts'], rules: [{ paths: ['run/test_*.py'], why: 'x' }, { paths: ['run/t.py', 'src/c.ts'] }, { why: 'no paths' }] }
    expect(dropExcludedPaths(config, ['run'])).toEqual({ pins: { 'src/b.ts': 2 }, files: ['src/b.ts'], rules: [{ paths: ['src/c.ts'] }, { why: 'no paths' }] })
  })

  it('rewrites the configs and the docs index of a tree, leaves a project file alone and reports the files', () => {
    const root = temp.make()
    mkdirSync(join(root, 'ios/A.xcodeproj'), { recursive: true })
    mkdirSync(join(root, 'docs'), { recursive: true })
    writeFileSync(join(root, 'ios/A.xcodeproj/project.pbxproj'), 'x\n\t\tCODE_SIGN_STYLE = Automatic;\n')
    writeFileSync(join(root, 'docs/README.md'), '- [Gone](gone.md): x\n- [Kept](kept.md): y\n')
    mkdirSync(join(root, 'config'), { recursive: true })
    writeFileSync(join(root, 'config/pins.json'), JSON.stringify({ 'docs/gone.md': 1, 'docs/kept.md': 2 }))
    writeFileSync(join(root, 'config/untouched.json'), '{"a": 1}\n')
    expect(pruneExport(root, ['docs/gone.md']).sort()).toEqual(['config/pins.json', 'docs/README.md'])
    expect(JSON.parse(readFileSync(join(root, 'config/pins.json'), 'utf8'))).toEqual({ 'docs/kept.md': 2 })
    expect(readFileSync(join(root, 'docs/README.md'), 'utf8')).toBe('- [Kept](kept.md): y\n')
    expect(readFileSync(join(root, 'ios/A.xcodeproj/project.pbxproj'), 'utf8')).toBe('x\n\t\tCODE_SIGN_STYLE = Automatic;\n')
    expect(pruneExport(root, ['docs/gone.md'])).toEqual([])
  })
})
