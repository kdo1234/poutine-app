import { useAui } from '@assistant-ui/react'
import { chatDisplayTitle, chatTabTitleText, useChatThreadTitles } from './assistantChatChromeModel'
import { Folder } from 'lucide-react'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { chatDockItem, chatSearchResultDockItem } from './dockItem'
import { chatNoProjectFilterValue, untitledChatTitle } from '../domain/chatSearch'
import { chatPreviewMetaItems } from '../app/listMetaBuilders'
import { chatMetadataFromReadModelRow, chatReadModelRowById, chatSearchResultFromReadModelRow, queryChatReadModelRows } from '../app/chatReadModelRows'
import { READ_MODEL_MAIN_LIST_LIMIT, readModelListAvailabilityLabel, type ReadModelListQuerySource } from '../app/readModelListRows'
import type { DockListItem, WorkspaceOpenMode } from '../app/types'
import { nextChatId, type VaultChatMetadata } from '../services/chatVault'
import { ListCreateButton } from './ListCreateButton'
import { ObjectListToolbar } from './ObjectList'
import { ArchiveFilter } from './listFilterParts'
import type { ArchiveListFilter } from '../domain/listFilterTypes'
import { SearchInput } from './SearchInput'
import { SelectInput } from './FormAtoms'
import { compareCodePoints } from '../domain/compareCodePoints'

export type FieldDictationRenderer = (id: string, label: string, apply: (text: string) => void) => ReactNode

type ChatThreadRow = {
  source: 'open' | 'saved'
  remoteId: string
  title: string
  metadata?: VaultChatMetadata
}

export type ChatListPanelProps = {
  disabled: boolean
  renderDictationButton?: FieldDictationRenderer
  searchValue: string
  onSearchChange: (value: string) => void
  showSearch?: boolean
  /** The chats come from one bounded read-model query (search and project filter included, READ-1). */
  readModel: ReadModelListQuerySource | null | undefined
  /** The chats open in panels: titled like their tabs (the live thread title, else the saved one). */
  openThreads?: Array<{ remoteId: string }>
  onOpenThread: (remoteId?: string, mode?: WorkspaceOpenMode) => void
  trailingAction?: ReactNode
  projectOptions?: string[]
  projectLabel?: (projectId: string) => string
  renderDockList: (items: DockListItem[], options?: { emptyLabel?: string; className?: string; paginationKey?: string }) => ReactNode
  renderSelectionToggle: (listKey: string, items: DockListItem[]) => ReactNode
}

export function ChatListPanel({
  disabled,
  renderDictationButton,
  searchValue,
  onSearchChange,
  showSearch = true,
  readModel,
  openThreads = [],
  onOpenThread,
  trailingAction,
  projectOptions = [],
  projectLabel = (projectId) => projectId,
  renderDockList,
  renderSelectionToggle,
}: ChatListPanelProps) {
  const aui = useAui()
  const threadTitles = useChatThreadTitles()
  const [projectFilter, setProjectFilter] = useState('')
  const [archive, setArchive] = useState<ArchiveListFilter>('active')
  const trimmedQuery = searchValue.trim()
  const filteredProjectOptions = useMemo(() => projectOptions.filter(Boolean), [projectOptions])
  const chatMatchesProject = useCallback((metadata: VaultChatMetadata | undefined) => {
    if (!projectFilter) return true
    if (projectFilter === chatNoProjectFilterValue) return !metadata?.projectId
    return metadata?.projectId === projectFilter
  }, [projectFilter])
  const labelForProject = useCallback((projectId: string | undefined) => projectId ? projectLabel(projectId) : undefined, [projectLabel])
  // The index answers the list (it follows every chat write through the device index owner).
  const listResult = disabled ? undefined : queryChatReadModelRows(readModel, {
    search: trimmedQuery,
    filters: { archive, ...(projectFilter ? { projectId: projectFilter } : {}) },
    limit: READ_MODEL_MAIN_LIST_LIMIT,
  })
  const listRows = listResult?.rows
  const chatMetadata = useMemo(() => new Map((listRows ?? []).map((row) => [row.id, chatMetadataFromReadModelRow(row)])), [listRows])
  const openThreadMetadata = (remoteId: string) => chatMetadata.get(remoteId) ?? (() => {
    const row = disabled ? undefined : chatReadModelRowById(readModel, remoteId)
    return row ? chatMetadataFromReadModelRow(row) : undefined
  })()

  const openThread = useCallback((remoteId: string, mode?: WorkspaceOpenMode) => {
    onOpenThread(remoteId, mode)
    void aui.threads().switchToThread(remoteId)
  }, [aui, onOpenThread])

  function createThread() {
    onOpenThread(nextChatId())
  }

  const items = useMemo(() => {
    if (trimmedQuery) {
      return (listRows ?? [])
        .map((row) => ({ result: chatSearchResultFromReadModelRow(row, trimmedQuery), metadata: chatMetadata.get(row.id) }))
        .map(({ result, metadata }) => {
          const metadataProjectLabel = labelForProject(metadata?.projectId)
          return chatSearchResultDockItem(result, {
            metadata,
            metaItems: chatPreviewMetaItems(metadata, result.preview, metadataProjectLabel),
            openChatPanel: openThread,
          })
        })
    }

    const openThreadIds = new Set(openThreads.map((thread) => thread.remoteId))
    const openThreadRows: ChatThreadRow[] = openThreads.map((thread) => {
      const metadata = openThreadMetadata(thread.remoteId)
      return {
        source: 'open',
        remoteId: thread.remoteId,
        title: chatTabTitleText(chatDisplayTitle(threadTitles.get(thread.remoteId) ?? '', metadata?.title)),
        metadata,
      }
    })
    const savedThreadRows: ChatThreadRow[] = Array.from(chatMetadata.values())
      .filter((thread) => !openThreadIds.has(thread.remoteId))
      .map((thread) => ({ source: 'saved', remoteId: thread.remoteId, title: thread.title || untitledChatTitle, metadata: thread }))
    return openThreadRows.concat(savedThreadRows)
      .filter((thread) => thread.source === 'open' ? chatMatchesProject(thread.metadata) : true)
      .sort((left, right) => Number(Boolean(right.metadata?.pinned)) - Number(Boolean(left.metadata?.pinned)) || compareCodePoints(right.metadata?.updatedAt ?? '', left.metadata?.updatedAt ?? ''))
      .map((thread) => chatDockItem({
        ...thread,
        metaItems: chatPreviewMetaItems(thread.metadata, undefined, labelForProject(thread.metadata?.projectId)),
      }, { openChatPanel: openThread }))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- openThreadMetadata reads the render's read-model view
  }, [chatMatchesProject, chatMetadata, labelForProject, listRows, openThread, openThreads, readModel, threadTitles, trimmedQuery])

  const listKey = trimmedQuery
    ? `main:chats:search:${trimmedQuery}:${items.length}:${items.slice(0, 8).map((item) => item.id).join(',')}:${items.slice(-8).map((item) => item.id).join(',')}`
    : `main:chats:${items.length}:${items.slice(0, 8).map((item) => item.id).join(',')}:${items.slice(-8).map((item) => item.id).join(',')}`
  // READ-5: while the index can't answer, the list says so instead of "No chats".
  const emptyLabel = readModelListAvailabilityLabel(listResult) ?? (trimmedQuery ? 'No chats match' : 'No chats')

  return (
    <>
      <ObjectListToolbar>
        <ListCreateButton label="New chat" disabled={disabled} onClick={createThread} />
        {items.length > 0 ? renderSelectionToggle(listKey, items) : null}
        {showSearch ? (
          <SearchInput
            className="chat-search"
            disabled={disabled}
            label="Search chats"
            value={searchValue}
            onChange={onSearchChange}
            dictationButton={renderDictationButton?.('chat-search:text', 'chat search', (text) => onSearchChange(searchValue.trim() ? `${searchValue} ${text}` : text))}
          />
        ) : null}
        {filteredProjectOptions.length > 0 ? (
          <SelectInput
            className="chat-project-filter"
            controlClassName="field-control text-input-control schema-select-control list-filter-select-control"
            label="Filter chats by project"
            value={projectFilter}
            disabled={disabled}
            icon={<Folder size={14} aria-hidden="true" />}
            onChange={setProjectFilter}
          >
            <option value="">Any Project</option>
            <option value={chatNoProjectFilterValue}>No Project</option>
            {filteredProjectOptions.map((projectId) => (
              <option key={projectId} value={projectId}>{projectLabel(projectId)}</option>
            ))}
          </SelectInput>
        ) : null}
        <ArchiveFilter value={archive} onChange={setArchive} ariaLabel="Filter chats by archive" labelled={false} />
        {trailingAction ? <span className="dock-list-trailing-action">{trailingAction}</span> : null}
      </ObjectListToolbar>
      {renderDockList(items, { className: 'main-dock-list', paginationKey: listKey, emptyLabel })}
    </>
  )
}
