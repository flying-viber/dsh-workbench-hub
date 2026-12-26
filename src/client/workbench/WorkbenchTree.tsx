import React, { useCallback, useEffect, useState } from 'react'
import {
  computeFolderTodoStats,
  makeTodoKey,
  stripFileExtension,
  type FolderTodoStats,
  type WorkbenchProfile,
  type WorkbenchTodoEntry,
  type WorkbenchTodoMap,
  type WorkbenchValidationResponse,
  type WorkspaceFsEntry,
} from '../../shared/types.js'
import { listWorkspaceDir } from '../api.js'
import {
  FileIcon,
  IconChevron,
  IconFolder,
  IconSchedule,
  IconSession,
  IconTodo,
  IconWorkspace,
} from '../icons.js'

export type SelectedTreeNode =
  | { kind: 'schedule'; key: 'schedule' }
  | { kind: 'session'; key: string; workspaceId: string; sessionId: string; workspaceTitle: string }
  | { kind: 'file'; key: string; workspaceId: string; path: string; invalid?: boolean }

export function selectionKeyForItem(workspaceId: string, kind: 'session' | 'file', target: string): string {
  return `${workspaceId}:${kind}:${target}`
}

interface DirCacheState {
  loading: boolean
  error?: string
  entries?: WorkspaceFsEntry[]
}

export interface WorkbenchTreeProps {
  profile: WorkbenchProfile
  todos: WorkbenchTodoMap
  workspacesById: Record<string, { id: string; title: string; path: string; sessionIds: string[] }>
  sessionsById: Record<string, { id: string; title?: string }>
  archivedSessionIds: Set<string>
  validation: WorkbenchValidationResponse | null
  selected: SelectedTreeNode | null
  onSelect: (node: SelectedTreeNode) => void
}

function buildFileTodoTooltip(entry: WorkbenchTodoEntry): string {
  const lines = [`待办事项：${entry.count} 项`]
  if (entry.note) lines.push(`说明：${entry.note}`)
  if (entry.updatedBy === 'llm') lines.push('来源：大模型自动更新')
  else if (entry.updatedBy === 'user') lines.push('来源：手动设置')
  return lines.join('\n')
}

function buildFolderTodoTooltip(stats: FolderTodoStats): string {
  const lines = [`待办事项汇总：共 ${stats.totalCount} 项`]
  if (stats.ownCount > 0) {
    lines.push(`当前文件夹自身：${stats.ownCount} 项${stats.ownNote ? `（${stats.ownNote}）` : ''}`)
  }
  if (stats.childrenCount > 0) {
    lines.push(`子项待办合计：${stats.childrenCount} 项`)
    for (const child of stats.childrenDetails.slice(0, 6)) {
      const shortName = stripFileExtension(child.path.split('/').pop() || child.path)
      lines.push(`  • ${shortName}: ${child.count}${child.note ? `（${child.note}）` : ''}`)
    }
    if (stats.childrenDetails.length > 6) {
      lines.push(`  • 等其余 ${stats.childrenDetails.length - 6} 项...`)
    }
  }
  return lines.join('\n')
}

function TodoBadge({ count, tooltip }: { count: number; tooltip?: string }) {
  if (!count || count <= 0) return null
  return (
    <span className="dsh-wb-todo-badge" title={tooltip || `待办: ${count}`} data-testid="wb-todo-badge">
      <IconTodo size={11} />
      <span>待办:{count}</span>
    </span>
  )
}

function FolderSubTree({
  workspaceId,
  relPath,
  name,
  depth,
  invalid,
  todos,
  expandedFolders,
  dirCache,
  selected,
  onToggleFolder,
  onSelectFile,
}: {
  workspaceId: string
  relPath: string
  name: string
  depth: number
  invalid: boolean
  todos: WorkbenchTodoMap
  expandedFolders: Set<string>
  dirCache: Record<string, DirCacheState>
  selected: SelectedTreeNode | null
  onToggleFolder: (workspaceId: string, relPath: string) => void
  onSelectFile: (workspaceId: string, filePath: string, isInvalid?: boolean) => void
}) {
  const cacheKey = `${workspaceId}::${relPath}`
  const isExpanded = expandedFolders.has(cacheKey)
  const state = dirCache[cacheKey]
  const padLeft = 10 + depth * 16
  const folderStats = computeFolderTodoStats(todos, workspaceId, relPath)

  return (
    <div>
      <button
        type="button"
        className="dsh-wb-node"
        style={{ paddingLeft: padLeft }}
        data-invalid={invalid || undefined}
        onClick={() => {
          if (!invalid) onToggleFolder(workspaceId, relPath)
        }}
        title={folderStats.totalCount > 0 ? `${relPath}\n${buildFolderTodoTooltip(folderStats)}` : relPath}
      >
        <span className="dsh-wb-node-chevron">
          <IconChevron size={11} expanded={isExpanded && !invalid} />
        </span>
        <span className="dsh-wb-node-icon">
          <IconFolder size={15} open={isExpanded && !invalid} />
        </span>
        <span className="dsh-wb-node-label">{name}</span>
        {!invalid && folderStats.totalCount > 0 && (
          <TodoBadge count={folderStats.totalCount} tooltip={buildFolderTodoTooltip(folderStats)} />
        )}
        {invalid && <span className="dsh-wb-node-tag">已失效</span>}
      </button>

      {isExpanded && !invalid && (
        <div>
          {state?.loading && (
            <div className="dsh-wb-tree-hint" style={{ paddingLeft: padLeft + 22 }}>
              加载中...
            </div>
          )}
          {state?.error && (
            <div className="dsh-wb-tree-hint" style={{ paddingLeft: padLeft + 22, color: '#ef4444' }}>
              {state.error}
            </div>
          )}
          {!state?.loading && !state?.error && state?.entries && state.entries.length === 0 && (
            <div className="dsh-wb-tree-hint" style={{ paddingLeft: padLeft + 22 }}>
              空文件夹
            </div>
          )}
          {state?.entries
            ?.filter((entry) => !entry.name.startsWith('.'))
            .map((entry) => {
              if (entry.type === 'directory') {
                return (
                  <FolderSubTree
                    key={entry.path}
                    workspaceId={workspaceId}
                    relPath={entry.path}
                    name={entry.name}
                    depth={depth + 1}
                    invalid={false}
                    todos={todos}
                    expandedFolders={expandedFolders}
                    dirCache={dirCache}
                    selected={selected}
                    onToggleFolder={onToggleFolder}
                    onSelectFile={onSelectFile}
                  />
                )
              }
              const fileKey = selectionKeyForItem(workspaceId, 'file', entry.path)
              const todoEntry = todos[makeTodoKey(workspaceId, entry.path)]
              return (
                <button
                  key={entry.path}
                  type="button"
                  className="dsh-wb-node"
                  style={{ paddingLeft: padLeft + 16 }}
                  data-selected={selected?.key === fileKey}
                  onClick={() => onSelectFile(workspaceId, entry.path)}
                  title={todoEntry ? `${entry.path}\n${buildFileTodoTooltip(todoEntry)}` : entry.path}
                >
                  <span className="dsh-wb-node-chevron" />
                  <span className="dsh-wb-node-icon">
                    <FileIcon filename={entry.name} size={15} />
                  </span>
                  <span className="dsh-wb-node-label">{stripFileExtension(entry.name)}</span>
                  {todoEntry && todoEntry.count > 0 && (
                    <TodoBadge count={todoEntry.count} tooltip={buildFileTodoTooltip(todoEntry)} />
                  )}
                </button>
              )
            })}
        </div>
      )}
    </div>
  )
}

export function WorkbenchTree({
  profile,
  todos,
  workspacesById,
  sessionsById,
  archivedSessionIds,
  validation,
  selected,
  onSelect,
}: WorkbenchTreeProps) {
  // Expanded workspace IDs (default all expanded)
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(new Set())
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set())
  const [dirCache, setDirCache] = useState<Record<string, DirCacheState>>({})

  const loadDir = useCallback(async (workspaceId: string, relPath: string) => {
    const cacheKey = `${workspaceId}::${relPath}`
    setDirCache((prev) => ({ ...prev, [cacheKey]: { ...prev[cacheKey], loading: true, error: undefined } }))
    try {
      const res = await listWorkspaceDir(workspaceId, relPath)
      const filtered = res.entries.filter((e) => !e.name.startsWith('.'))
      setDirCache((prev) => ({ ...prev, [cacheKey]: { loading: false, entries: filtered } }))
    } catch (err) {
      setDirCache((prev) => ({
        ...prev,
        [cacheKey]: { loading: false, error: err instanceof Error ? err.message : String(err) },
      }))
    }
  }, [])

  // Refresh already-expanded folder caches when validation updates
  useEffect(() => {
    for (const key of expandedFolders) {
      const sepIdx = key.indexOf('::')
      if (sepIdx === -1) continue
      const wsId = key.slice(0, sepIdx)
      const rel = key.slice(sepIdx + 2)
      if (!dirCache[key]?.entries && !dirCache[key]?.loading) {
        void loadDir(wsId, rel)
      }
    }
  }, [expandedFolders, dirCache, loadDir])

  const handleToggleWorkspace = (wsId: string) => {
    setCollapsedWorkspaces((prev) => {
      const next = new Set(prev)
      if (next.has(wsId)) next.delete(wsId)
      else next.add(wsId)
      return next
    })
  }

  const handleToggleFolder = (workspaceId: string, relPath: string) => {
    const cacheKey = `${workspaceId}::${relPath}`
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(cacheKey)) {
        next.delete(cacheKey)
      } else {
        next.add(cacheKey)
        if (!dirCache[cacheKey]?.entries) {
          void loadDir(workspaceId, relPath)
        }
      }
      return next
    })
  }

  const handleSelectFile = (workspaceId: string, filePath: string, isInvalid = false) => {
    onSelect({
      kind: 'file',
      key: selectionKeyForItem(workspaceId, 'file', filePath),
      workspaceId,
      path: filePath,
      invalid: isInvalid,
    })
  }

  return (
    <div className="dsh-wb-tree-scroll" data-testid="wb-tree">
      {profile.showSchedule && (
        <button
          type="button"
          className="dsh-wb-node"
          data-selected={selected?.kind === 'schedule'}
          onClick={() => onSelect({ kind: 'schedule', key: 'schedule' })}
          data-testid="wb-tree-schedule"
        >
          <span className="dsh-wb-node-chevron" />
          <span className="dsh-wb-node-icon">
            <IconSchedule size={15} />
          </span>
          <span className="dsh-wb-node-label">定时任务</span>
        </button>
      )}

      {profile.workspaces.map((wsCfg) => {
        const liveWs = workspacesById[wsCfg.workspaceId]
        const wsTitle = liveWs?.title || wsCfg.cachedTitle || wsCfg.workspaceId
        const valState = validation?.workspaces[wsCfg.workspaceId]
        const wsInvalid = !liveWs || valState === 'missing' || valState === 'missing-dir'
        const isWsExpanded = !collapsedWorkspaces.has(wsCfg.workspaceId)

        return (
          <div key={wsCfg.workspaceId} data-testid={`wb-tree-ws-${wsCfg.workspaceId}`}>
            <button
              type="button"
              className="dsh-wb-node"
              data-invalid={wsInvalid || undefined}
              onClick={() => handleToggleWorkspace(wsCfg.workspaceId)}
              title={liveWs?.path || wsCfg.cachedPath || wsTitle}
              style={{ fontWeight: 600 }}
            >
              <span className="dsh-wb-node-chevron">
                <IconChevron size={11} expanded={isWsExpanded} />
              </span>
              <span className="dsh-wb-node-icon">
                <IconWorkspace size={15} />
              </span>
              <span className="dsh-wb-node-label">{wsTitle}</span>
              {wsInvalid && <span className="dsh-wb-node-tag">已失效</span>}
            </button>

            {isWsExpanded &&
              wsCfg.items.map((item) => {
                if (item.kind === 'session') {
                  const sessionMeta = sessionsById[item.target]
                  const existsInWs = Boolean(liveWs?.sessionIds.includes(item.target))
                  const isArchived = archivedSessionIds.has(item.target)
                  const sessionInvalid = wsInvalid || !sessionMeta || !existsInWs || isArchived
                  const cachedValid = item.cachedName && item.cachedName !== '会话 session-' ? item.cachedName : undefined
                  const label = sessionMeta?.title?.trim() || cachedValid || `会话 ${item.target.replace(/^session-/, '').slice(0, 8)}`
                  const nodeKey = selectionKeyForItem(wsCfg.workspaceId, 'session', item.target)

                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="dsh-wb-node"
                      style={{ paddingLeft: 26 }}
                      data-selected={selected?.key === nodeKey}
                      data-invalid={sessionInvalid || undefined}
                      onClick={() => {
                        if (sessionInvalid) return
                        onSelect({
                          kind: 'session',
                          key: nodeKey,
                          workspaceId: wsCfg.workspaceId,
                          sessionId: item.target,
                          workspaceTitle: wsTitle,
                        })
                      }}
                      title={label}
                    >
                      <span className="dsh-wb-node-chevron" />
                      <span className="dsh-wb-node-icon">
                        <IconSession size={15} />
                      </span>
                      <span className="dsh-wb-node-label">{label}</span>
                      {sessionInvalid && <span className="dsh-wb-node-tag">已失效</span>}
                    </button>
                  )
                }

                if (item.kind === 'folder') {
                  const pathExists = validation?.paths[wsCfg.workspaceId]?.[item.target]
                  const folderInvalid = wsInvalid || pathExists === false
                  const folderName = item.target.split('/').pop() || item.target
                  return (
                    <FolderSubTree
                      key={item.id}
                      workspaceId={wsCfg.workspaceId}
                      relPath={item.target}
                      name={folderName}
                      depth={1}
                      invalid={folderInvalid}
                      todos={todos}
                      expandedFolders={expandedFolders}
                      dirCache={dirCache}
                      selected={selected}
                      onToggleFolder={handleToggleFolder}
                      onSelectFile={handleSelectFile}
                    />
                  )
                }

                // kind === 'file'
                const pathExists = validation?.paths[wsCfg.workspaceId]?.[item.target]
                const fileInvalid = wsInvalid || pathExists === false
                const fileName = item.target.split('/').pop() || item.target
                const fileKey = selectionKeyForItem(wsCfg.workspaceId, 'file', item.target)
                const todoEntry = todos[makeTodoKey(wsCfg.workspaceId, item.target)]

                return (
                  <button
                    key={item.id}
                    type="button"
                    className="dsh-wb-node"
                    style={{ paddingLeft: 26 }}
                    data-selected={selected?.key === fileKey}
                    data-invalid={fileInvalid || undefined}
                    onClick={() => handleSelectFile(wsCfg.workspaceId, item.target, fileInvalid)}
                    title={todoEntry ? `${item.target}\n${buildFileTodoTooltip(todoEntry)}` : item.target}
                  >
                    <span className="dsh-wb-node-chevron" />
                    <span className="dsh-wb-node-icon">
                      <FileIcon filename={fileName} size={15} />
                    </span>
                    <span className="dsh-wb-node-label">{stripFileExtension(fileName)}</span>
                    {!fileInvalid && todoEntry && todoEntry.count > 0 && (
                      <TodoBadge count={todoEntry.count} tooltip={buildFileTodoTooltip(todoEntry)} />
                    )}
                    {fileInvalid && <span className="dsh-wb-node-tag">已失效</span>}
                  </button>
                )
              })}
          </div>
        )
      })}
    </div>
  )
}
