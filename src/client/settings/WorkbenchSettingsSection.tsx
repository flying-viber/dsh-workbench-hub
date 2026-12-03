import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type {
  HostWorkspaceInfo,
  WorkbenchConfig,
  WorkbenchItemConfig,
  WorkbenchNodeKind,
  WorkbenchWorkspaceConfig,
  WorkspaceFsEntry,
} from '../../shared/types.js'
import { fetchHostWorkspaces, scanWorkspaceFs, workbenchStore } from '../api.js'
import { FileIcon, IconFolder, IconGrip, IconSession, IconWorkspace } from '../icons.js'

interface SessionSummaryLike {
  id: string
  title?: string
  cwd?: string
  updatedAt?: string
  blank?: boolean
}

interface WorkspaceEntryLike {
  workspaceId: string
  title: string
  path?: string
  sessionIds: readonly string[]
}

export interface WorkbenchSettingsProps {
  close: () => void
  useWorkspaces?: <T>(selector: (state: { items: readonly WorkspaceEntryLike[]; archivedSessionIds?: readonly string[] }) => T) => T
  useSessions?: <T>(selector: (state: { byId: Record<string, SessionSummaryLike> }) => T) => T
}

function makeItemId(kind: WorkbenchNodeKind, target: string): string {
  return `${kind}:${target}`
}

function shortSessionLabel(id: string): string {
  return `会话 ${id.replace(/^session-/, '').slice(0, 8)}`
}

function moveArrayItem<T>(arr: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) {
    return [...arr]
  }
  const copy = [...arr]
  const [picked] = copy.splice(from, 1)
  copy.splice(to, 0, picked)
  return copy
}

export function WorkbenchSettingsSection({ useWorkspaces, useSessions }: WorkbenchSettingsProps) {
  const storeSnap = useSyncExternalStore(workbenchStore.subscribe, workbenchStore.getSnapshot)
  const { config, loaded, loading, saving, error: storeError } = storeSnap

  const clientWorkspaces = useWorkspaces ? useWorkspaces((s) => s.items) : []
  const archivedIds = useWorkspaces ? useWorkspaces((s) => s.archivedSessionIds ?? []) : []
  const sessionsById = useSessions ? useSessions((s) => s.byId) : {}

  const [hostWorkspaces, setHostWorkspaces] = useState<HostWorkspaceInfo[]>([])
  const [selectedWsId, setSelectedWsId] = useState<string>('')
  const [editingWsId, setEditingWsId] = useState<string | null>(null)

  const [scanFiles, setScanFiles] = useState<WorkspaceFsEntry[]>([])
  const [scanFolders, setScanFolders] = useState<WorkspaceFsEntry[]>([])
  const [scanTruncated, setScanTruncated] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)

  const [pickedSessions, setPickedSessions] = useState<Set<string>>(new Set())
  const [pickedFiles, setPickedFiles] = useState<Set<string>>(new Set())
  const [pickedFolders, setPickedFolders] = useState<Set<string>>(new Set())

  const [sessionFilter, setSessionFilter] = useState('')
  const [fileFilter, setFileFilter] = useState('')
  const [folderFilter, setFolderFilter] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  // Drag state
  const [dragWsIdx, setDragWsIdx] = useState<number | null>(null)
  const [overWsIdx, setOverWsIdx] = useState<number | null>(null)
  const [dragChild, setDragChild] = useState<{ wsId: string; idx: number } | null>(null)
  const [overChild, setOverChild] = useState<{ wsId: string; idx: number } | null>(null)

  useEffect(() => {
    void workbenchStore.ensureLoaded()
    void fetchHostWorkspaces()
      .then((list) => {
        setHostWorkspaces(list)
        setSelectedWsId((prev) => prev || list[0]?.id || '')
      })
      .catch(() => {})
  }, [])

  const mergedWorkspaces = useMemo(() => {
    const map = new Map<string, { id: string; title: string; path: string; status: string; sessionIds: string[] }>()
    for (const hw of hostWorkspaces) {
      map.set(hw.id, {
        id: hw.id,
        title: hw.title === 'default-workspace' ? '默认工作空间' : hw.title,
        path: hw.path,
        status: hw.status,
        sessionIds: [...hw.sessionIds],
      })
    }
    for (const cw of clientWorkspaces) {
      const existing = map.get(cw.workspaceId)
      if (existing) {
        if (cw.sessionIds.length > 0) existing.sessionIds = [...cw.sessionIds]
      } else {
        map.set(cw.workspaceId, {
          id: cw.workspaceId,
          title: cw.title === 'default-workspace' ? '默认工作空间' : cw.title,
          path: cw.path ?? '',
          status: 'ok',
          sessionIds: [...cw.sessionIds],
        })
      }
    }
    return [...map.values()]
  }, [hostWorkspaces, clientWorkspaces])

  useEffect(() => {
    if (!selectedWsId && mergedWorkspaces.length > 0) {
      setSelectedWsId(mergedWorkspaces[0].id)
    }
  }, [selectedWsId, mergedWorkspaces])

  const selectedWs = useMemo(
    () => mergedWorkspaces.find((w) => w.id === selectedWsId),
    [mergedWorkspaces, selectedWsId],
  )

  const existingWsConfig = useMemo(
    () => config.workspaces.find((w) => w.workspaceId === selectedWsId),
    [config.workspaces, selectedWsId],
  )

  // Refresh files & folders when selected workspace changes
  useEffect(() => {
    if (!selectedWsId) {
      setScanFiles([])
      setScanFolders([])
      return
    }
    let cancelled = false
    setScanning(true)
    setScanError(null)
    void scanWorkspaceFs(selectedWsId)
      .then((res) => {
        if (cancelled) return
        // Double-enforce hidden file/folder filtering on client
        setScanFiles(res.files.filter((f) => !f.path.split('/').some((seg) => seg.startsWith('.'))))
        setScanFolders(res.folders.filter((d) => !d.path.split('/').some((seg) => seg.startsWith('.'))))
        setScanTruncated(res.truncated)
        setScanning(false)
      })
      .catch((err) => {
        if (cancelled) return
        setScanError(err instanceof Error ? err.message : String(err))
        setScanFiles([])
        setScanFolders([])
        setScanning(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedWsId])

  const archivedSet = useMemo(() => new Set(archivedIds), [archivedIds])

  const availableSessions = useMemo(() => {
    if (!selectedWs) return []
    const q = sessionFilter.trim().toLowerCase()
    return selectedWs.sessionIds
      .filter((id) => !archivedSet.has(id))
      .map((id) => {
        const meta = sessionsById[id]
        const title = meta?.title?.trim() || shortSessionLabel(id)
        return { id, title }
      })
      .filter((s) => !q || s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q))
  }, [selectedWs, archivedSet, sessionsById, sessionFilter])

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase()
    return q ? scanFiles.filter((f) => f.path.toLowerCase().includes(q)) : scanFiles
  }, [scanFiles, fileFilter])

  const filteredFolders = useMemo(() => {
    const q = folderFilter.trim().toLowerCase()
    return q ? scanFolders.filter((d) => d.path.toLowerCase().includes(q)) : scanFolders
  }, [scanFolders, folderFilter])

  const handleWorkspaceChange = (nextWsId: string) => {
    setSelectedWsId(nextWsId)
    setEditingWsId(null)
    setPickedSessions(new Set())
    setPickedFiles(new Set())
    setPickedFolders(new Set())
    setSessionFilter('')
    setFileFilter('')
    setFolderFilter('')
    setNotice(null)
  }

  const togglePick = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, val: string) => {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(val)) next.delete(val)
      else next.add(val)
      return next
    })
  }

  const persistConfig = useCallback(async (next: WorkbenchConfig, msg?: string) => {
    try {
      await workbenchStore.saveConfig(next)
      if (msg) setNotice(msg)
    } catch (err) {
      setNotice(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])

  const handleToggleSchedule = async (checked: boolean) => {
    await persistConfig({ ...config, showSchedule: checked })
  }

  const handleAddOrUpdateWorkspace = async () => {
    if (!selectedWs) return
    const sessionItems: WorkbenchItemConfig[] = [...pickedSessions].map((sid) => {
      const sTitle = sessionsById[sid]?.title?.trim() || shortSessionLabel(sid)
      return { id: makeItemId('session', sid), kind: 'session', target: sid, cachedName: sTitle }
    })
    const fileItems: WorkbenchItemConfig[] = [...pickedFiles].map((path) => ({
      id: makeItemId('file', path),
      kind: 'file',
      target: path,
      cachedName: path.split('/').pop() || path,
    }))
    const folderItems: WorkbenchItemConfig[] = [...pickedFolders].map((path) => ({
      id: makeItemId('folder', path),
      kind: 'folder',
      target: path,
      cachedName: path.split('/').pop() || path,
    }))

    const isEditingThis = editingWsId === selectedWs.id
    const existing = config.workspaces.find((w) => w.workspaceId === selectedWs.id)

    let nextWorkspaces: WorkbenchWorkspaceConfig[]
    if (existing) {
      if (isEditingThis) {
        // Replace items while preserving relative order for items that remain;
        // newly added sessions go to the front, newly added files/folders append at the end.
        const selectedKeys = new Set([
          ...sessionItems.map((i) => i.id),
          ...fileItems.map((i) => i.id),
          ...folderItems.map((i) => i.id),
        ])
        const kept = existing.items.filter((i) => selectedKeys.has(i.id))
        const keptSet = new Set(kept.map((i) => i.id))
        const newSessions = sessionItems.filter((i) => !keptSet.has(i.id))
        const newRest = [...fileItems, ...folderItems].filter((i) => !keptSet.has(i.id))
        const mergedItems = [...newSessions, ...kept, ...newRest]
        nextWorkspaces = config.workspaces.map((w) =>
          w.workspaceId === selectedWs.id
            ? { ...w, cachedTitle: selectedWs.title, cachedPath: selectedWs.path, items: mergedItems }
            : w,
        )
        setEditingWsId(null)
        await persistConfig({ ...config, workspaces: nextWorkspaces }, `已更新工作空间「${selectedWs.title}」的展示项`)
      } else {
        // Duplicate add: merge new picks into existing workspace without creating a duplicate root
        const keptSet = new Set(existing.items.map((i) => i.id))
        const newSessions = sessionItems.filter((i) => !keptSet.has(i.id))
        const newRest = [...fileItems, ...folderItems].filter((i) => !keptSet.has(i.id))
        const mergedItems = [...newSessions, ...existing.items, ...newRest]
        nextWorkspaces = config.workspaces.map((w) =>
          w.workspaceId === selectedWs.id
            ? { ...w, cachedTitle: selectedWs.title, cachedPath: selectedWs.path, items: mergedItems }
            : w,
        )
        await persistConfig(
          { ...config, workspaces: nextWorkspaces },
          `已将新选中项合并至工作空间「${selectedWs.title}」（已自动去重并保留现有顺序）`,
        )
      }
    } else {
      // New workspace: sessions default first, then files and folders
      const newEntry: WorkbenchWorkspaceConfig = {
        workspaceId: selectedWs.id,
        cachedTitle: selectedWs.title,
        cachedPath: selectedWs.path,
        items: [...sessionItems, ...fileItems, ...folderItems],
      }
      nextWorkspaces = [...config.workspaces, newEntry]
      await persistConfig({ ...config, workspaces: nextWorkspaces }, `已添加工作空间「${selectedWs.title}」到工作台`)
    }

    setPickedSessions(new Set())
    setPickedFiles(new Set())
    setPickedFolders(new Set())
  }

  const handleEditWorkspace = (wsCfg: WorkbenchWorkspaceConfig) => {
    setSelectedWsId(wsCfg.workspaceId)
    setEditingWsId(wsCfg.workspaceId)
    const sess = new Set<string>()
    const files = new Set<string>()
    const folders = new Set<string>()
    for (const item of wsCfg.items) {
      if (item.kind === 'session') sess.add(item.target)
      else if (item.kind === 'file') files.add(item.target)
      else if (item.kind === 'folder') folders.add(item.target)
    }
    setPickedSessions(sess)
    setPickedFiles(files)
    setPickedFolders(folders)
    setNotice(`正在编辑「${wsCfg.cachedTitle || wsCfg.workspaceId}」，调整上方勾选后点击保存更新`)
  }

  const handleRemoveWorkspace = async (workspaceId: string) => {
    const nextWorkspaces = config.workspaces.filter((w) => w.workspaceId !== workspaceId)
    if (editingWsId === workspaceId) {
      setEditingWsId(null)
      setPickedSessions(new Set())
      setPickedFiles(new Set())
      setPickedFolders(new Set())
    }
    await persistConfig({ ...config, workspaces: nextWorkspaces })
  }

  const handleRemoveItem = async (workspaceId: string, itemId: string) => {
    const nextWorkspaces = config.workspaces.map((w) =>
      w.workspaceId === workspaceId ? { ...w, items: w.items.filter((i) => i.id !== itemId) } : w,
    )
    await persistConfig({ ...config, workspaces: nextWorkspaces })
  }

  const handleMoveWorkspace = async (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return
    const nextWorkspaces = moveArrayItem(config.workspaces, fromIdx, toIdx)
    await persistConfig({ ...config, workspaces: nextWorkspaces })
  }

  const handleMoveChild = async (workspaceId: string, fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return
    const nextWorkspaces = config.workspaces.map((w) =>
      w.workspaceId === workspaceId ? { ...w, items: moveArrayItem(w.items, fromIdx, toIdx) } : w,
    )
    await persistConfig({ ...config, workspaces: nextWorkspaces })
  }

  const totalPicked = pickedSessions.size + pickedFiles.size + pickedFolders.size

  return (
    <div className="dsh-wb-settings" data-testid="workbench-settings">
      <div className="dsh-wb-banner">
        在此页面配置「工作台」需要聚合展示的工作空间及其下的大模型会话、文件与文件夹。所有变更会自动保存，工作台目录树将严格按照下方列表顺序呈现；系统已自动过滤以 <code>.</code> 开头的隐藏文件与隐藏目录。
      </div>

      {/* 1. Schedule toggle */}
      <div className="dsh-wb-card">
        <div className="dsh-wb-row-between">
          <div>
            <h3 className="dsh-wb-card-title">是否展示定时任务</h3>
            <p className="dsh-wb-card-sub">开启后，将在工作台目录树的最顶部第一项引入完整定时任务视图。</p>
          </div>
          <label className="dsh-wb-switch">
            <input
              type="checkbox"
              checked={config.showSchedule}
              onChange={(e) => void handleToggleSchedule(e.target.checked)}
              data-testid="wb-toggle-schedule"
            />
            <span>{config.showSchedule ? '已开启' : '已关闭'}</span>
          </label>
        </div>
      </div>

      {/* 2. Workspace content builder */}
      <div className="dsh-wb-card">
        <div className="dsh-wb-row-between">
          <div>
            <h3 className="dsh-wb-card-title">工作空间内容配置</h3>
            <p className="dsh-wb-card-sub">先选择一个工作空间，再多选其下的大模型会话、文件或文件夹。</p>
          </div>
          {editingWsId && (
            <button
              type="button"
              className="dsh-wb-btn dsh-wb-btn-sm"
              onClick={() => {
                setEditingWsId(null)
                setPickedSessions(new Set())
                setPickedFiles(new Set())
                setPickedFolders(new Set())
                setNotice(null)
              }}
            >
              退出编辑
            </button>
          )}
        </div>

        <div>
          <select
            className="dsh-wb-select"
            value={selectedWsId}
            onChange={(e) => handleWorkspaceChange(e.target.value)}
            data-testid="wb-workspace-select"
          >
            {mergedWorkspaces.length === 0 && <option value="">暂无可用工作空间</option>}
            {mergedWorkspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.title} ({ws.path || ws.id})
              </option>
            ))}
          </select>
        </div>

        {existingWsConfig && editingWsId !== selectedWsId && (
          <div className="dsh-wb-warn-box">
            提示：工作空间「{selectedWs?.title}」已在下方展示列表中。继续点击添加将自动合并新选中的项目（不产生重复根节点）；如需增删现有勾选项，也可直接点击下方该工作空间的「编辑」。
          </div>
        )}

        {scanError && <div className="dsh-wb-warn-box">扫描工作空间目录失败：{scanError}</div>}
        {scanTruncated && (
          <div className="dsh-wb-warn-box">目录文件数超过单次扫描上限，仅展示前 4000 个条目，可使用搜索快速定位。</div>
        )}

        <div className="dsh-wb-picker-grid">
          {/* Sessions */}
          <div className="dsh-wb-picker-box">
            <div className="dsh-wb-picker-head">
              <div className="dsh-wb-picker-title-row">
                <span>大模型会话 ({pickedSessions.size}/{availableSessions.length})</span>
                <button
                  type="button"
                  className="dsh-wb-btn dsh-wb-btn-sm"
                  onClick={() => {
                    if (pickedSessions.size === availableSessions.length) {
                      setPickedSessions(new Set())
                    } else {
                      setPickedSessions(new Set(availableSessions.map((s) => s.id)))
                    }
                  }}
                >
                  {pickedSessions.size === availableSessions.length && availableSessions.length > 0 ? '清空' : '全选'}
                </button>
              </div>
              <input
                type="text"
                className="dsh-wb-input"
                placeholder="筛选会话..."
                value={sessionFilter}
                onChange={(e) => setSessionFilter(e.target.value)}
              />
            </div>
            <div className="dsh-wb-picker-list" data-testid="wb-session-picker">
              {availableSessions.length === 0 ? (
                <div className="dsh-wb-tree-hint" style={{ padding: 12 }}>当前工作空间暂无可选会话</div>
              ) : (
                availableSessions.map((s) => (
                  <label key={s.id} className="dsh-wb-check-row">
                    <input
                      type="checkbox"
                      checked={pickedSessions.has(s.id)}
                      onChange={() => togglePick(setPickedSessions, s.id)}
                    />
                    <IconSession size={14} />
                    <span className="dsh-wb-check-text" title={s.title}>{s.title}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          {/* Files */}
          <div className="dsh-wb-picker-box">
            <div className="dsh-wb-picker-head">
              <div className="dsh-wb-picker-title-row">
                <span>文件 ({pickedFiles.size}/{scanFiles.length})</span>
                <button
                  type="button"
                  className="dsh-wb-btn dsh-wb-btn-sm"
                  onClick={() => setPickedFiles(new Set())}
                  disabled={pickedFiles.size === 0}
                >
                  清空
                </button>
              </div>
              <input
                type="text"
                className="dsh-wb-input"
                placeholder="筛选文件（已过滤隐藏文件）..."
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
              />
            </div>
            <div className="dsh-wb-picker-list" data-testid="wb-file-picker">
              {scanning ? (
                <div className="dsh-wb-tree-hint" style={{ padding: 12 }}>正在扫描文件...</div>
              ) : filteredFiles.length === 0 ? (
                <div className="dsh-wb-tree-hint" style={{ padding: 12 }}>暂无可选文件</div>
              ) : (
                filteredFiles.slice(0, 500).map((f) => (
                  <label key={f.path} className="dsh-wb-check-row">
                    <input
                      type="checkbox"
                      checked={pickedFiles.has(f.path)}
                      onChange={() => togglePick(setPickedFiles, f.path)}
                    />
                    <FileIcon filename={f.name} size={14} />
                    <span className="dsh-wb-check-text" title={f.path}>{f.path}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          {/* Folders */}
          <div className="dsh-wb-picker-box">
            <div className="dsh-wb-picker-head">
              <div className="dsh-wb-picker-title-row">
                <span>文件夹 ({pickedFolders.size}/{scanFolders.length})</span>
                <button
                  type="button"
                  className="dsh-wb-btn dsh-wb-btn-sm"
                  onClick={() => setPickedFolders(new Set())}
                  disabled={pickedFolders.size === 0}
                >
                  清空
                </button>
              </div>
              <input
                type="text"
                className="dsh-wb-input"
                placeholder="筛选文件夹（已过滤隐藏目录）..."
                value={folderFilter}
                onChange={(e) => setFolderFilter(e.target.value)}
              />
            </div>
            <div className="dsh-wb-picker-list" data-testid="wb-folder-picker">
              {scanning ? (
                <div className="dsh-wb-tree-hint" style={{ padding: 12 }}>正在扫描文件夹...</div>
              ) : filteredFolders.length === 0 ? (
                <div className="dsh-wb-tree-hint" style={{ padding: 12 }}>暂无可选文件夹</div>
              ) : (
                filteredFolders.slice(0, 500).map((d) => (
                  <label key={d.path} className="dsh-wb-check-row">
                    <input
                      type="checkbox"
                      checked={pickedFolders.has(d.path)}
                      onChange={() => togglePick(setPickedFolders, d.path)}
                    />
                    <IconFolder size={14} />
                    <span className="dsh-wb-check-text" title={d.path}>{d.path}</span>
                  </label>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="dsh-wb-row-between">
          <span style={{ fontSize: 12.5, color: 'var(--dsw-alias-label-secondary, #57606a)' }}>
            {notice || (saving ? '正在保存...' : storeError ? `错误：${storeError}` : '新添加时，大模型会话默认排在该工作空间最前面')}
          </span>
          <button
            type="button"
            className="dsh-wb-btn dsh-wb-btn-primary"
            disabled={!selectedWs || saving || (editingWsId !== selectedWsId && totalPicked === 0)}
            onClick={() => void handleAddOrUpdateWorkspace()}
            data-testid="wb-add-btn"
          >
            {editingWsId === selectedWsId
              ? '保存更新'
              : existingWsConfig
                ? `合并添加到工作空间 (${totalPicked})`
                : `添加到工作台 (${totalPicked})`}
          </button>
        </div>
      </div>

      {/* 3. Configured list with 2-level drag & drop */}
      <div className="dsh-wb-card">
        <div className="dsh-wb-row-between">
          <div>
            <h3 className="dsh-wb-card-title">已配置展示列表（支持一/二级拖拽排序）</h3>
            <p className="dsh-wb-card-sub">
              拖动工作空间卡片可调整一级顺序；拖动子项（会话、文件、文件夹）可调整同一工作空间内的显示顺序。
            </p>
          </div>
          {loading && !loaded && <span style={{ fontSize: 12 }}>加载中...</span>}
        </div>

        {config.workspaces.length === 0 ? (
          <div className="dsh-wb-tree-hint" style={{ padding: '16px 8px', textAlign: 'center' }}>
            暂未添加任何工作空间，请从上方选择工作空间与内容后点击「添加到工作台」。
          </div>
        ) : (
          <div className="dsh-wb-ws-list" data-testid="wb-configured-list">
            {config.workspaces.map((wsCfg, wsIndex) => {
              const liveWs = mergedWorkspaces.find((w) => w.id === wsCfg.workspaceId)
              const wsTitle = liveWs?.title || wsCfg.cachedTitle || wsCfg.workspaceId
              const wsMissing = !liveWs || liveWs.status !== 'ok'

              return (
                <div
                  key={wsCfg.workspaceId}
                  className="dsh-wb-ws-item"
                  data-dragging={dragWsIdx === wsIndex}
                  data-drag-over={overWsIdx === wsIndex && dragWsIdx !== null && dragWsIdx !== wsIndex}
                  draggable
                  onDragStart={(e) => {
                    if (dragChild !== null) return
                    setDragWsIdx(wsIndex)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', `ws:${wsIndex}`)
                  }}
                  onDragOver={(e) => {
                    if (dragWsIdx === null) return
                    e.preventDefault()
                    setOverWsIdx(wsIndex)
                  }}
                  onDrop={(e) => {
                    if (dragWsIdx === null) return
                    e.preventDefault()
                    const from = dragWsIdx
                    setDragWsIdx(null)
                    setOverWsIdx(null)
                    void handleMoveWorkspace(from, wsIndex)
                  }}
                  onDragEnd={() => {
                    setDragWsIdx(null)
                    setOverWsIdx(null)
                  }}
                >
                  <div className="dsh-wb-ws-head">
                    <span className="dsh-wb-drag-handle" title="拖拽调整工作空间顺序">
                      <IconGrip size={14} />
                    </span>
                    <IconWorkspace size={16} />
                    <span style={{ fontWeight: 600, fontSize: 13, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {wsTitle}
                    </span>
                    {wsMissing && <span className="dsh-wb-node-tag">目录异常/已删除</span>}
                    <button
                      type="button"
                      className="dsh-wb-btn dsh-wb-btn-sm"
                      disabled={wsIndex === 0}
                      onClick={() => void handleMoveWorkspace(wsIndex, wsIndex - 1)}
                      title="上移工作空间"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="dsh-wb-btn dsh-wb-btn-sm"
                      disabled={wsIndex === config.workspaces.length - 1}
                      onClick={() => void handleMoveWorkspace(wsIndex, wsIndex + 1)}
                      title="下移工作空间"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="dsh-wb-btn dsh-wb-btn-sm"
                      onClick={() => handleEditWorkspace(wsCfg)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="dsh-wb-btn dsh-wb-btn-sm dsh-wb-btn-danger"
                      onClick={() => void handleRemoveWorkspace(wsCfg.workspaceId)}
                    >
                      删除
                    </button>
                  </div>

                  <div className="dsh-wb-child-list">
                    {wsCfg.items.length === 0 ? (
                      <div className="dsh-wb-tree-hint" style={{ padding: '6px 8px' }}>
                        该工作空间暂未包含展示子项，可点击上方「编辑」添加。
                      </div>
                    ) : (
                      wsCfg.items.map((item, itemIdx) => {
                        const cachedValid = item.cachedName && item.cachedName !== '会话 session-' ? item.cachedName : undefined
                        const liveTitle =
                          item.kind === 'session'
                            ? sessionsById[item.target]?.title?.trim() || cachedValid || shortSessionLabel(item.target)
                            : item.target
                        const kindLabel =
                          item.kind === 'session' ? '会话' : item.kind === 'folder' ? '文件夹' : '文件'

                        return (
                          <div
                            key={item.id}
                            className="dsh-wb-child-row"
                            data-drag-over={
                              overChild?.wsId === wsCfg.workspaceId &&
                              overChild?.idx === itemIdx &&
                              dragChild?.wsId === wsCfg.workspaceId &&
                              dragChild?.idx !== itemIdx
                            }
                            draggable
                            onDragStart={(e) => {
                              e.stopPropagation()
                              setDragChild({ wsId: wsCfg.workspaceId, idx: itemIdx })
                              e.dataTransfer.effectAllowed = 'move'
                              e.dataTransfer.setData('text/plain', `item:${wsCfg.workspaceId}:${itemIdx}`)
                            }}
                            onDragOver={(e) => {
                              if (!dragChild || dragChild.wsId !== wsCfg.workspaceId) return
                              e.preventDefault()
                              e.stopPropagation()
                              setOverChild({ wsId: wsCfg.workspaceId, idx: itemIdx })
                            }}
                            onDrop={(e) => {
                              if (!dragChild || dragChild.wsId !== wsCfg.workspaceId) return
                              e.preventDefault()
                              e.stopPropagation()
                              const from = dragChild.idx
                              setDragChild(null)
                              setOverChild(null)
                              void handleMoveChild(wsCfg.workspaceId, from, itemIdx)
                            }}
                            onDragEnd={() => {
                              setDragChild(null)
                              setOverChild(null)
                            }}
                          >
                            <span className="dsh-wb-drag-handle" title="拖拽调整子项顺序">
                              <IconGrip size={13} />
                            </span>
                            {item.kind === 'session' ? (
                              <IconSession size={14} />
                            ) : item.kind === 'folder' ? (
                              <IconFolder size={14} />
                            ) : (
                              <FileIcon filename={item.target} size={14} />
                            )}
                            <span className="dsh-wb-check-text" title={liveTitle}>
                              {liveTitle}
                            </span>
                            <span className="dsh-wb-pill">{kindLabel}</span>
                            <button
                              type="button"
                              className="dsh-wb-btn dsh-wb-btn-sm"
                              disabled={itemIdx === 0}
                              onClick={() => void handleMoveChild(wsCfg.workspaceId, itemIdx, itemIdx - 1)}
                              title="上移"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="dsh-wb-btn dsh-wb-btn-sm"
                              disabled={itemIdx === wsCfg.items.length - 1}
                              onClick={() => void handleMoveChild(wsCfg.workspaceId, itemIdx, itemIdx + 1)}
                              title="下移"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="dsh-wb-btn dsh-wb-btn-sm dsh-wb-btn-danger"
                              onClick={() => void handleRemoveItem(wsCfg.workspaceId, item.id)}
                            >
                              移除
                            </button>
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
