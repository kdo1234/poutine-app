import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'smol-toml'
import { byKindOrder, checkFormKeys, generate, kindHookSources, kindPanelsSource, objectPanelShapesSource, kindRegistrySwiftSource, SPEC } from './generate-kinds.mjs'

const header = 'kind = "thing"\npluralId = "things"\nlabelSingular = "Thing"\nlabelPlural = "Things"\nlucideIcon = "box"\nsfSymbol = "shippingbox"\n'
const nameField = '[[fields]]\nkey = "name"\ntype = "text"\n'

const made = []
afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

/** A temp folder with one valid thing.kind.toml, `extra` text appended before the field, and `fieldExtra` after it. */
function plant({ top = '', field = '', after = '', files = {}, head = header } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinds-'))
  fs.writeFileSync(path.join(dir, 'thing.kind.toml'), `${head}${top}\n${nameField}${field}\n${after}\n`)
  made.push(dir)
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  return dir
}
const errorsOf = (options) => generate(plant(options)).errors

describe('generate-kinds', () => {
  it('a kind without pluralId is refused', () => {
    expect(errorsOf({ head: header.replace('pluralId = "things"\n', '') }).join('\n')).toContain('thing: pluralId is required')
  })

  it('a bad [id] shape regex is refused', () => {
    expect(errorsOf({ top: '[id]\nshape = "^thing_("\n' }).join('\n')).toContain('id.shape: ^thing_( is not a valid regular expression')
  })

  it('idShape is the derived pattern, or the [id] shape when set', () => {
    expect(generate(plant()).json.kinds.thing.kindPolicy.idShape).toBe('^thing_[A-Za-z0-9]{8}$')
    expect(generate(plant({ top: '[id]\nshape = "^thing_x+$"\n' })).json.kinds.thing.kindPolicy.idShape).toBe('^thing_x+$')
  })

  it('refuses an unknown key at every level', () => {
    const errors = errorsOf({
      top: '[lisst]\nx = 1\n[readModel.title]\nfeilds = ["name"]\n[code]\nfoo = "x"\n',
      field: 'filtrable = true\n',
      after: '[[list.filters]]\nkey = "a"\ntype = "string"\nfoo = 1\n',
    }).join('\n')
    expect(errors).toContain('unknown key "filtrable" (did you mean "filterable"?)')
    expect(errors).toContain('top level: unknown key "lisst"')
    expect(errors).toContain('readModel.title: unknown key "feilds" (did you mean "fields"?)')
    expect(errors).toContain('list.filters[a]: unknown key "foo"')
    expect(errors).toContain('code: unknown key "foo"')
    expect(errors).toContain('fields[name]')
  })

  it('refuses a wrong type', () => {
    expect(errorsOf({ top: '[navigation]\nshowInSidebar = "yes"\n' }).join('\n')).toContain('navigation.showInSidebar: expected boolean, found string')
  })

  it('collects every error and writes nothing', () => {
    const dir = plant({ top: 'bogus = 1\n[navigation]\nshowInSidebar = "yes"\n', field: 'nope = 2\n' })
    const result = generate(dir)
    expect(result.errors.length).toBeGreaterThanOrEqual(3)
    expect(result.json).toBeUndefined()
    expect(fs.readdirSync(dir)).toEqual(['thing.kind.toml'])
  })

  it.each([
    ['tableName', 'tableName = "x"\n', ''],
    ['sortOptions', '', '[list]\nsortOptions = true\n'],
    ['previewPills', '', '[list]\npreviewPills = ["pinned"]\n'],
    ['[archive]', '[archive]\narchivable = true\n', ''],
    ['system on a field', '', ''],
    ['createMode', '', ''],
    ['requiredInForm', '', ''],
    ['draftKey', '', ''],
    ['filterDefaults', '', '[list]\nfilterDefaults = { a = 1 }\n'],
  ])('refuses each key the key list says is gone: %s', (label, top, after) => {
    const fieldKeys = { 'system on a field': 'system = true\n', createMode: 'createMode = "x"\n', requiredInForm: 'requiredInForm = true\n', draftKey: 'draftKey = "x"\n' }
    expect(errorsOf({ top, after, field: fieldKeys[label] ?? '' }).join('\n')).toContain('unknown key')
  })

  it('a generator refuses readOnly on firstName', () => {
    expect(errorsOf({ field: 'readOnly = true\nwriter = "user"\n' }).join('\n')).toContain('readOnly needs writer = "machine".')
  })

  it('readOnly needs writer = machine', () => {
    expect(errorsOf({ field: 'readOnly = true\n' }).join('\n')).toContain('thing.name: readOnly needs writer = "machine".')
    expect(errorsOf({ field: 'readOnly = true\nwriter = "machine"\naiWritable = true\n' }).join('\n')).toContain("thing.name: readOnly can't be aiWritable.")
    expect(errorsOf({ field: 'widgetFields = ["a"]\n' }).join('\n')).toContain('widgetFields needs widget')
  })

  it.each([
    ['an unknown widget', 'widget = "fancyBody"\n', 'fields[name].widget: "fancyBody" is not one of'],
    ['an unknown showWhen field', 'showWhen = "has(record.nothing)"\n', 'thing.name: showWhen names unknown "record.nothing"'],
    ['showWhen reading context', 'showWhen = "has(context.x)"\n', 'thing.name: showWhen may read only record and today (rule 3): "context.x"'],
    ['an optionLabels key outside options', 'optionLabels = { zzz = "Z" }\n', 'thing.name: optionLabels names "zzz", not in options'],
    ['a showWhen that does not parse', 'showWhen = "record.name =="\n', 'thing.name: showWhen '],
    ['a platform that does not exist', 'platforms = ["mac"]\n', 'thing.name: platforms names "mac"'],
  ])('checkFormKeys refuses %s', (_label, field, message) => {
    expect(errorsOf({ field }).join('\n')).toContain(message)
  })

  it('checkFormKeys refuses widgetFields naming a visible field or an unknown one', () => {
    const errors = []
    checkFormKeys('thing', [{ key: 'name', widget: 'w', widgetFields: ['name', 'other', 'gone'] }, { key: 'other' }], errors)
    expect(errors).toEqual(['thing.name: unknown widget "w"', 'thing.name: widgetFields "other" must be panelHidden', 'thing.name: widgetFields names unknown field "gone"'])
  })

  it('checkFormKeys accepts showWhen over record, today, has and size, and writes the form keys into ui', () => {
    const field = 'showWhen = "has(record.name) && size(record.name) > 0 && record.name != today"\nplatforms = ["desktop"]\nslot = "after"\npanelLabel = "Nm"\nfullWidth = true\ndictation = false\n'
    expect(errorsOf({ field })).toEqual([])
    const ui = generate(plant({ field })).json.kinds.thing.schema.fields.find((f) => f.key === 'name').ui
    expect(ui).toMatchObject({ showWhen: expect.any(String), platforms: ['desktop'], slot: 'after', panelLabel: 'Nm', fullWidth: true, dictation: false })
    expect(generate(plant()).json.kinds.thing.schema.fields.find((f) => f.key === 'id').ui.panelHidden).toBe(true)
  })

  it('markdown = true lands in the field policy and is absent otherwise (KIND-2)', () => {
    expect(generate(plant({ field: 'markdown = true\n' })).json.kinds.thing.fieldPolicy.name.markdown).toBe(true)
    expect(generate(plant()).json.kinds.thing.fieldPolicy.name.markdown).toBeUndefined()
  })

  it('aiWritable defaults from writer, and aiWritable = true on a machine field is kept', () => {
    const user = generate(plant()).json.kinds.thing.fieldPolicy.name
    expect(user).toMatchObject({ writer: 'user', aiWritable: true, aiVisible: true })
    const machine = generate(plant({ field: 'writer = "machine"\n' })).json.kinds.thing.fieldPolicy.name
    expect(machine).toMatchObject({ writer: 'machine', aiWritable: false })
    const kept = generate(plant({ field: 'writer = "machine"\naiWritable = true\n' })).json.kinds.thing.fieldPolicy.name
    expect(kept.aiWritable).toBe(true)
  })

  it('a panelHidden field is not AI-visible unless it says aiVisible = true', () => {
    expect(generate(plant({ field: 'panelHidden = true\n' })).json.kinds.thing.fieldPolicy.name.aiVisible).toBe(false)
    expect(generate(plant({ field: 'panelHidden = true\naiVisible = true\n' })).json.kinds.thing.fieldPolicy.name.aiVisible).toBe(true)
  })

  it('base fields are machine', () => {
    const policy = generate(plant()).json.kinds.thing.fieldPolicy
    for (const key of ['id', 'createdAt', 'updatedAt', 'pinned', 'archived']) expect(policy[key]).toEqual({ writer: 'machine', aiWritable: false, aiVisible: true })
  })

  it('output is byte-stable', () => {
    const dir = plant({ after: '[[list.filters]]\nkey = "name"\ntype = "string"\ndefault = "x"\n' })
    expect(JSON.stringify(generate(dir).json)).toBe(JSON.stringify(generate(dir).json))
  })

  it('list filters become filter defaults, with archive active first', () => {
    const json = generate(plant({ after: '[list]\ntitleField = "name"\n[[list.filters]]\nkey = "name"\ntype = "string"\ndefault = "x"\n' })).json
    expect(json.kinds.thing.listFilterDefaults).toEqual({ archive: 'active', name: 'x' })
  })

  it('reads a record descriptor without adding to kinds', () => {
    const record = 'record = "gadget"\nlabelSingular = "Gadget"\nlabelPlural = "Gadgets"\nlucideIcon = "box"\nsfSymbol = "box"\ndirectory = "gadget"\nidPrefix = "gadget"\nextensions = ["json"]\npanelIdKey = "gadgetId"\n'
    const json = generate(plant({ files: { 'gadget.record.toml': record } })).json
    expect(Object.keys(json.kinds)).toEqual(['thing'])
    expect(json.records.gadget).toMatchObject({ directory: 'gadget', extensions: ['json'] })
    expect(json.records.gadget.navigation.navigation.showInSidebar).toBe(false)
  })

  const gadgetRecord = 'record = "gadget"\nlabelSingular = "Gadget"\nlabelPlural = "Gadgets"\nlucideIcon = "box"\nsfSymbol = "box"\ndirectory = "gadget"\nidPrefix = "gadget"\nextensions = ["json"]\npanelIdKey = "gadgetId"\n'

  it('refuses an unknown key in a record', () => {
    const result = generate(plant({ files: { 'gadget.record.toml': `${gadgetRecord}[readModel]\nalais = "g"\n` } }))
    expect(result.errors?.join('\n')).toMatch(/gadget\.record\.toml.*alais/u)
  })

  it("a record's read model has the kind's key order", () => {
    const readModel = '[readModel]\nalias = "g"\nrelatedPreviewRows = ["a"]\nsearchColumns = ["name"]\n[readModel.title]\nfields = ["name"]\n[readModel.globalSearch]\nmetaField = "name"\n[[readModel.indexes]]\ncolumns = ["a"]\n[[readModel.columns]]\nkey = "id"\nlist = true\n'
    const json = generate(plant({ files: { 'gadget.record.toml': gadgetRecord + readModel } })).json
    expect(Object.keys(json.records.gadget.readModel)).toEqual(['kind', 'fields', 'joins', 'indexOverrides', 'listRow', 'alias', 'title', 'searchColumns', 'globalSearch'])
    expect(json.records.gadget.readModel.globalSearch).toEqual({ meta: { field: 'name' } })
  })

  it('refuses panel component, panel module and handWritten', () => {
    const errors = errorsOf({ top: '[panel]\ncomponent = "X"\nmodule = "y"\n[handWritten]\nregistrations = ["a"]\n' }).join('\n')
    expect(errors).toContain('panel: unknown key "component"')
    expect(errors).toContain('panel: unknown key "module"')
    expect(errors).toContain('unknown key "handWritten"')
  })

  it('everything.kind.toml uses every non-leaving key', () => {
    const repoKinds = path.join(import.meta.dirname, '..', 'kinds', 'examples')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinds-'))
    made.push(dir)
    fs.copyFileSync(path.join(repoKinds, 'everything.kind.toml'), path.join(dir, 'everything.kind.toml'))
    expect(generate(dir).errors).toEqual([])
    const raw = parse(fs.readFileSync(path.join(dir, 'everything.kind.toml'), 'utf8'))
    const leaving = new Set(['list.deleteBlock', 'poutineView.filterValues', 'readModel.filterExtension', 'fields.onDelete', 'fields.widget', 'fields.widgetFields' /* until F1b-1 names the widgets */])
    const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
    const missing = []
    const walk = (spec, objects, prefix) => {
      for (const [key, type] of Object.entries(spec)) {
        const where = prefix + key
        if (leaving.has(where)) continue
        const items = objects.map((o) => o[key]).filter((v) => v !== undefined)
        if (!items.length) { missing.push(where); continue }
        if (type.table) walk(type.table, items.filter(plain), `${where}.`)
        else if (type.array) walk(type.array, items.flat().filter(plain), `${where}.`)
        else if (type.map?.table) walk(type.map.table, items.flatMap((m) => Object.values(m)), `${where}.`)
        else if (type.rows) walk(type.rows.table, items.filter(plain), `${where}.`)
      }
    }
    walk(SPEC, [raw], '')
    expect(missing).toEqual([])
  })

  it('refuses a fact the schema owns in [capture]', () => {
    expect(errorsOf({ top: '[capture]\nlabel = "Thing"\nformat = "poutine.thing.v1"\n' }).join('\n')).toMatch(/format/)
  })

  it('refuses a typo mrege on a field', () => {
    expect(errorsOf({ field: 'mrege = "text"\n' }).join('\n')).toMatch(/mrege/)
  })

  it('refuses merge = {} with neither rowKey nor keys', () => {
    expect(errorsOf({ after: '[[fields]]\nkey = "ext"\ntype = "table"\nmerge = {}\n' }).join('\n')).toContain('neither rowKey nor keys')
  })

  it('refuses a paperRows field with no rowKey', () => {
    expect(errorsOf({ after: '[[fields]]\nkey = "rows"\ntype = "paperRows"\n' }).join('\n')).toContain('needs merge = { rowKey')
  })

  it("refuses a [code] hooks name that isn't an override", () => {
    expect(errorsOf({ top: '[code]\napp = "package.json"\nhooks = ["mergeObjects"]\n' }).join('\n')).toContain('"mergeObjects", which is not an override hook')
  })

  it('refuses a module without satisfies', () => {
    expect(errorsOf({ top: '[code]\napp = "package.json"\n' }).join('\n')).toContain("package.json must end with satisfies LayerHooks<'app', 'thing'>")
  })

  it('record hooks refuse a module without satisfies RecordHooks', () => {
    expect(errorsOf({ top: '[code]\nrecord = "package.json"\n' }).join('\n')).toContain('package.json must end with satisfies RecordHooks')
  })

  it("a plain kind's registry entry is {}", () => {
    const sources = kindHookSources(generate(plant()).json.kinds)
    expect(sources['appHooks.generated.ts']).toContain('  thing: {},')
    expect(sources['kindContexts.generated.ts']).toContain('  thing: object')
  })

  it('refuses [code] hooks with no [code] app', () => {
    expect(errorsOf({ top: '[code]\nhooks = ["prepareSave"]\n' }).join('\n')).toContain('[code] hooks is not empty but [code] app names no module')
  })
})

describe('kindPanelsSource', () => {
  it('a kind with no [code] panel key gets the generic panel, a keyed one its own component', () => {
    const kinds = { thing: { kind: 'thing', kindPolicy: {} }, task: { kind: 'task', kindPolicy: { code: { panel: 'src/components/TaskObjectPanel.tsx' } } } }
    const text = kindPanelsSource(kinds, path.resolve('.'))
    expect(text).toContain("thing: lazyGenericSchemaObjectPanel('thing'),")
    expect(text).toContain('task: TaskObjectPanel,')
    expect(text).not.toContain('lazy(')
  })

  it('a panel in neither lazy barrel is a local lazy import', () => {
    const kinds = { fieldnote: { kind: 'fieldnote', kindPolicy: { code: { panel: 'src/components/FieldnotePanel.tsx' } } } }
    const text = kindPanelsSource(kinds, path.resolve('.'))
    expect(text).toContain("const FieldnotePanel = lazy(() => import('../components/FieldnotePanel').then((module) => ({ default: module.FieldnotePanel })))")
    expect(text).toContain("import { lazy, type ComponentType } from 'react'")
    expect(text).not.toContain('lazyObjectPanels')
    expect(text).toContain('fieldnote: FieldnotePanel,')
  })
})

describe('kind order in the generated JSON', () => {
  it("orders kinds by today's order, and a new kind after them", () => {
    const { json } = generate(plant())
    expect(Object.keys(json.kinds)).toEqual(['thing'])
    const real = generate(path.resolve('kinds')).json
    const names = Object.keys(real.kinds)
    expect(names.slice(0, 4)).toEqual(['person', 'project', 'task', 'note'])
    expect(byKindOrder('zzz', 'learnpack')).toBeGreaterThan(0)
    expect(byKindOrder('aaa', 'zzz')).toBeLessThan(0)
  })
})

describe('the Swift kind document', () => {
  it('the Swift document lists every generated kind and extraFolders chat', () => {
    const { json } = generate(path.resolve('kinds'))
    const source = kindRegistrySwiftSource(json)
    const document = JSON.parse(source.split('"""')[1])
    expect(document.order).toEqual(Object.keys(json.kinds))
    expect(Object.keys(document.kinds).sort()).toEqual(Object.keys(json.kinds).sort())
    expect(document.extraFolders).toEqual(['chat'])
  })

  it('object panel shapes cover every kind, with person\'s extra field', () => {
    const { kinds } = generate(plant()).json
    const source = objectPanelShapesSource(kinds)
    for (const entry of Object.values(kinds)) {
      expect(source).toContain(`type: v.oneOf('${entry.kind}'),\n    ${entry.kind}Id: v.string,`)
      expect(source).toContain(`  ${entry.pluralId}: true,`)
    }
    expect(source.match(/v\.shape</gu)).toHaveLength(Object.keys(kinds).length)
  })
})
