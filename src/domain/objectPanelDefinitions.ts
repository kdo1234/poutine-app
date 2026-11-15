import { generatedNavigationRegistry, generatedObjectSchemas, generatedRuleDefinitions } from './poutineRules'
import { objectKindDisplayName } from './objectKindConfig'
import { objectBaseFieldKeys } from './objectSchemas'
import type { ObjectKind } from './types'

type ObjectPanelBodyRole = 'form' | 'list' | 'tool' | 'chat'

type ObjectPanelFieldDefinition = {
  key: string
  label: string
  control: string
  references?: string
  required: boolean
  order: number
  ui?: Record<string, unknown>
}

type ObjectPanelFieldGroupDefinition = {
  id: string
  label: string
  fieldKeys: string[]
}

export type ObjectPanelSectionDefinition = {
  id: string
  title: string
  objectType: ObjectKind
  /** Body backlinks, not the related kind's foreign key (task "In notes"). */
  backlinks?: boolean
  /** Row button when `backlinks` (task "Show in note"). */
  action?: string
}

type ObjectPreviewMetadataRule = {
  id: string
  when?: string
}

export type ObjectActionDefinition = {
  id: string
  label: string
  tooltip: string
  icon: string
  menuGroup: 'primary' | 'inspect' | 'danger'
  visibleWhen: string
  enabledWhen: string
  disabledReason?: string
}

type ObjectUiDefinition = {
  kind: ObjectKind
  label: string
  pluralLabel: string
  icon: string
  title: string
  displayField: string
  fields: ObjectPanelFieldDefinition[]
  sections: ObjectPanelSectionDefinition[]
  actionIds: string[]
  actions: ObjectActionDefinition[]
  panel: {
    titleField: string
    bodyRole: ObjectPanelBodyRole
    fieldGroups: ObjectPanelFieldGroupDefinition[]
    relatedSections: ObjectPanelSectionDefinition[]
    actions: string[]
  }
  preview: {
    titleField: string
    metadata: ObjectPreviewMetadataRule[]
  }
  navigation: {
    canOpenOnMac: boolean
    canOpenOnIpad: boolean
    canOpenOnIphone: boolean
  }
}

export type ObjectPanelDefinition = ObjectUiDefinition

const objectUiDefinitions = Object.fromEntries((Object.keys(generatedObjectSchemas) as ObjectKind[]).map((kind) => {
  const schema = generatedObjectSchemas[kind]
  const panelConfig = generatedRuleDefinitions.objectPanels[kind]
  const fields = schema.fields
    .filter((field) => !objectBaseFieldKeys.has(field.key) && (field.ui as { panelHidden?: boolean }).panelHidden !== true)
    .sort((left, right) => left.ui.order - right.ui.order)
    .map((field) => ({
      key: field.key,
      label: field.label,
      control: field.ui.control,
      references: field.references,
      required: field.required === true,
      order: field.ui.order,
      ui: field.ui,
    }))
  const actionIds = [...(generatedRuleDefinitions.objectActions.objects[kind]?.actionBar ?? [])]
  const navigation = navigationMetadataForKind(kind)
  return [kind, {
    kind,
    label: objectKindDisplayName(kind),
    pluralLabel: navigation.pluralLabel,
    icon: navigation.icon,
    title: objectKindDisplayName(kind),
    displayField: schema.displayField,
    fields,
    sections: (panelConfig?.relatedSections ?? []) as ObjectPanelSectionDefinition[],
    actionIds,
    actions: actionIds.map(objectActionDefinition),
    panel: {
      titleField: schema.displayField,
      bodyRole: 'form',
      fieldGroups: [{
        id: 'main',
        label: 'Main',
        fieldKeys: fields.map((field) => field.key),
      }],
      relatedSections: panelConfig?.relatedSections ?? [],
      actions: actionIds,
    },
    preview: {
      titleField: schema.displayField,
      metadata: ((generatedRuleDefinitions.previewMetadata[kind]?.items ?? []) as Array<{ id: string; when?: string }>).map((item) => ({
        id: item.id,
        when: item.when,
      })),
    },
    navigation: {
      canOpenOnMac: true,
      canOpenOnIpad: true,
      canOpenOnIphone: true,
    },
  } satisfies ObjectUiDefinition]
})) as unknown as Record<ObjectKind, ObjectUiDefinition>

export function objectPanelDefinition(kind: ObjectKind) {
  return objectUiDefinitions[kind]
}

export function objectUiDefinition(kind: ObjectKind) {
  return objectUiDefinitions[kind]
}

export function objectActionDefinition(actionId: string): ObjectActionDefinition {
  const action = generatedRuleDefinitions.objectActions.actions[actionId]
  return {
    id: actionId,
    label: action?.label ?? actionId,
    tooltip: action?.label ?? actionId,
    icon: action?.icon ?? '',
    menuGroup: action?.role === 'destructive' ? 'danger' : actionId === 'id' || actionId === 'history' || actionId === 'raw' ? 'inspect' : 'primary',
    visibleWhen: action?.showWhen ?? 'true',
    enabledWhen: action?.enableWhen ?? 'true',
  }
}

function navigationMetadataForKind(kind: ObjectKind): { pluralLabel: string; icon: string } {
  const item = Object.values(generatedNavigationRegistry.objects).find((candidate) => candidate.navigation.newAction === `new.${kind}`)
  return {
    pluralLabel: item?.display.label ?? `${objectKindDisplayName(kind)}s`,
    icon: item?.display.icon ?? '',
  }
}
