import { Save, Text } from 'lucide-react'
import type { ButtonHTMLAttributes, Dispatch, MouseEvent, ReactNode, SetStateAction } from 'react'
import { PanelIconButton } from '../components/PanelIconButton'
import { ObjectMetadataLine, PhoneActionOverflow, PhoneOverflowItem } from '../components/ObjectDetailPanel'
import { currentPlatformUiPolicy } from './platformPolicy'
import type { IdPopoverState, WorkspacePanel } from './types'
import { ownerPanelIdFromEventTarget } from './panelOwnership'
import { objectActionLabel } from '../domain/ruleAdapters'
import { PanelMoreMenu } from './PanelMoreMenu'

export interface PanelIconHelpersDeps {
  expandedWorkspacePanelId: string
  setExpandedWorkspacePanelId: Dispatch<SetStateAction<string>>
  setFocusedWorkspacePanelId: Dispatch<SetStateAction<string>>
  setObjectContextMenu: (value: null) => void
  setObjectChatMenu: (value: null) => void
  setIdPopover: Dispatch<SetStateAction<IdPopoverState>>
}

function renderPanelIconAction(options: {
  label: string
  className?: string
  disabled?: boolean
  title?: string
  onClick: () => void
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onPointerDown' | 'onTouchEnd'>, icon: ReactNode): ReactNode {
  return (
    <PanelIconButton
      className={options.className}
      disabled={options.disabled}
      title={options.title}
      label={options.label}
      onPointerDown={options.onPointerDown}
      onTouchEnd={options.onTouchEnd}
      onClick={options.onClick}
    >
      {icon}
    </PanelIconButton>
  )
}

export function makePanelIconHelpers(deps: PanelIconHelpersDeps) {
  function renderObjectTimestamps(record: { createdAt?: string; updatedAt?: string } | undefined) {
    return <ObjectMetadataLine record={record} />
  }

  function renderObjectHeaderMeta(record: { createdAt?: string; updatedAt?: string } | undefined) {
    return renderObjectTimestamps(record)
  }

  function renderPanelExpandAction(panel: Pick<WorkspacePanel, 'id'>) {
    if (currentPlatformUiPolicy().isPhone) return null
    // The expanded state is a dependency of the panel's render: the key re-renders the menu when it flips.
    return <PanelMoreMenu key={`${panel.id}:${deps.expandedWorkspacePanelId === panel.id}`} panelId={panel.id} />
  }

  function openIdPopover(event: MouseEvent<HTMLButtonElement>, label: string, value: string) {
    event.preventDefault()
    event.stopPropagation()
    const bounds = event.currentTarget.getBoundingClientRect()
    deps.setObjectContextMenu(null)
    deps.setObjectChatMenu(null)
    deps.setIdPopover((current) => (
      current?.label === label && current.value === value
        ? null
        : {
          ownerPanelId: ownerPanelIdFromEventTarget(event.currentTarget) ?? label,
          label,
          value,
          x: bounds.left,
          y: bounds.bottom + 4,
        }
    ))
  }

  function renderPanelSaveAction(label: string, disabled: boolean, onClick: () => void) {
    return renderPanelIconAction({ className: 'panel-save-button', disabled, label, onClick }, <Save size={14} />)
  }

  function rawButton(onClick: () => void) {
    const rawLabel = objectActionLabel('raw')
    return (
      <PhoneActionOverflow menuClassName="panel-action-overflow-menu">
        <PhoneOverflowItem icon={<Text size={16} />} label={rawLabel} tooltip={rawLabel} onClick={onClick} />
      </PhoneActionOverflow>
    )
  }

  return {
    renderPanelIconAction,
    renderObjectTimestamps,
    renderObjectHeaderMeta,
    renderPanelExpandAction,
    openIdPopover,
    renderPanelSaveAction,
    rawButton,
  }
}
