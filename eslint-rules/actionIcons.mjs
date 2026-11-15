/**
 * R7b E5 (UI-1): one Edit, one Share and one Refresh icon. The owner,
 * src/components/ActionIcons.tsx, exports EditActionIcon, ShareActionIcon and
 * RefreshActionIcon; every
 * other file draws those actions with them instead of importing a lucide edit, share or
 * refresh glyph. RotateCcw is restore and SquarePen is compose (new note): both stay free.
 */
export const actionIconOwnerFile = 'src/components/ActionIcons.tsx'

/** lucide name -> the owner's export (scripts/dev/codemods/46-action-icons.mjs moved the old imports). */
export const actionIconOwnerNames = {
  Edit: 'EditActionIcon',
  Edit2: 'EditActionIcon',
  Edit3: 'EditActionIcon',
  Pen: 'EditActionIcon',
  PenLine: 'EditActionIcon',
  Pencil: 'EditActionIcon',
  PencilLine: 'EditActionIcon',
  Share: 'ShareActionIcon',
  Share2: 'ShareActionIcon',
  RefreshCw: 'RefreshActionIcon',
  RefreshCcw: 'RefreshActionIcon',
  RotateCw: 'RefreshActionIcon',
}

/** Every lucide-react spelling of those glyphs: `Name`, `NameIcon` and `LucideName`. */
export const bannedActionIconImports = Object.keys(actionIconOwnerNames)
  .flatMap((name) => [name, `${name}Icon`, `Lucide${name}`])

export const actionIconMessage = 'UI-1 (E5): one icon, one meaning. Draw edit, share and refresh with EditActionIcon, ShareActionIcon or RefreshActionIcon from src/components/ActionIcons.tsx, not a lucide glyph.'

export const actionIconImportsConfig = {
  files: ['src/**/*.{ts,tsx}', 'electron/**/*.{ts,tsx}'],
  ignores: [actionIconOwnerFile],
  rules: {
    'no-restricted-imports': ['error', {
      paths: [{ name: 'lucide-react', importNames: bannedActionIconImports, message: actionIconMessage }],
    }],
  },
}
