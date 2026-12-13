import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  computeFolderTodoStats,
  makeTodoKey,
  type HostWorkspaceInfo,
  type WorkbenchIconId,
  type WorkbenchItemConfig,
  type WorkbenchNodeKind,
  type WorkbenchOfficeEngine,
  type WorkbenchProfile,
  type WorkbenchWorkspaceConfig,
  type WorkspaceFsEntry,
} from '../../shared/types.js'
import { fetchHostWorkspaces, scanWorkspaceFs, workbenchStore } from '../api.js'
import {
  FileIcon,
  IconFolder,
  IconGrip,
  IconSession,
  IconTodo,
  IconWorkspace,
  WORKBENCH_ICON_META,
  WorkbenchIcon,
} from '../icons.js'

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

interface SlotEntryLike {
  options?: { key?: string }
  key?: string
}

interface SlotsServiceLike {
  entriesOfSlot: (key: string) => readonly SlotEntryLike[]
  subscribe: (key: string, fn: () => void) => () => void
}

export interface WorkbenchSettingsProps {
  close: () => void
  slots?: SlotsServiceLike
  useWorkspaces?: <T>(selector: (state: { items: readonly WorkspaceEntryLike[]; archivedSessionIds?: readonly string[] }) => T) => T
  useSessions?: <T>(selector: (state: { byId: Record<string, SessionSummaryLike> }) => T) => T
}

function makeItemId(kind: WorkbenchNodeKind, target: string): string {
  return `${kind}:${target}`
}

function makeWorkbenchId(): string {
  return `wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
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

function InlineTodoInput({
  workspaceId,
  relPath,
  ownCount,
  ownNote,
  childrenCount,
  disabled,
  onCommit,
}: {
  workspaceId: string
  relPath: string
  ownCount: number
  ownNote?: string
  childrenCount?: number
  disabled?: boolean
  onCommit: (workspaceId: string, relPath: string, nextCount: number) => Promise<void>
}) {
  const [draft, setDraft] = useState<string>(ownCount > 0 ? String(ownCount) : '')

  useEffect(() => {
    setDraft(ownCount > 0 ? String(ownCount) : '')
  }, [ownCount])

  const commit = async (rawValue: string) => {
    const trimmed = rawValue.trim()
    const parsed = trimmed === '' ? 0 : Math.max(0, Math.min(9999, Math.floor(Number(trimmed))))
    if (!Number.isFinite(parsed)) {
      setDraft(ownCount > 0 ? String(ownCount) : '')
      return
    }
    if (parsed === ownCount) return
    await onCommit(workspaceId, relPath, parsed)
  }

  const tooltip = [
    ownCount > 0 ? `当前待办: ${ownCount}` : '设置待办个数（0 或留空表示无待办）',
    ownNote ? `备注: ${ownNote}` : '',
    childrenCount && childrenCount > 0 ? `子项汇总待办: +${childrenCount}（目录树共显示 ${ownCount + childrenCount}）` : '',
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div
      className="dsh-wb-todo-editor"
      title={tooltip}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <span className="dsh-wb-todo-editor-icon" data-active={ownCount > 0 || (childrenCount ?? 0) > 0 || undefined}>
        <IconTodo size={12} />
      </span>
      <span className="dsh-wb-todo-editor-label">待办</span>
      <input
        type="number"
        min={0}
        max={9999}
        step={1}
        className="dsh-wb-todo-input"
        placeholder="0"
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        data-testid={`wb-todo-input-${relPath}`}
      />
      {childrenCount !== undefined && childrenCount > 0 && (
        <span className="dsh-wb-todo-child-sum" title={`子文件/子文件夹共 ${childrenCount} 项待办`}>
          +{childrenCount}
        </span>
      )}
    </div>
  )
}

export function WorkbenchSettingsSection({ slots, useWorkspaces, useSessions }: WorkbenchSettingsProps) {
  const storeSnap = useSyncExternalStore(workbenchStore.subscribe, workbenchStore.getSnapshot)
  const { config, loaded, loading, saving, error: storeError } = storeSnap

  // Detect whether dsh-fast-office is currently installed & active in document preview slot
  const [docSlotVersion, setDocSlotVersion] = useState(0)
  useEffect(() => {
    if (!slots) return
    return slots.subscribe('sidebar.right.tab.document', () => setDocSlotVersion((v) => v + 1))
  }, [slots])

  const fastOfficeDetected = useMemo(() => {
    void docSlotVersion
    if (!slots) return false
    try {
      return slots
        .entriesOfSlot('sidebar.right.tab.document')
        .some((e) => (e.options?.key ?? e.key) === 'dsh-fast-office:document')
    } catch {
      return false
    }
  }, [slots, docSlotVersion])

  const officeEngine: WorkbenchOfficeEngine = config.officeEngine === 'fast-office' ? 'fast-office' : 'builtin'

  const handleSelectOfficeEngine = useCallback(
    async (next: WorkbenchOfficeEngine) => {
      if (next === officeEngine) return
      try {
        await workbenchStore.saveOfficeEngine(next)
        setNotice(
          next === 'fast-office'
            ? '已切换为 dsh-fast-office 套件，工作台打开 Word / Excel / PPT 将启用编辑功能'
            : '已切换为内置只读引擎（OfficeKit + SheetJS）',
        )
      } catch (err) {
        setNotice(`保存 Office 引擎设置失败：${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [officeEngine],
  )

  const clientWorkspaces = useWorkspaces ? useWorkspaces((s) => s.items) : []
  const archivedIds = useWorkspaces ? useWorkspaces((s) => s.archivedSessionIds ?? []) : []
  const sessionsById = useSessions ? useSessions((s) => s.byId) : {}

  // Multi-workbench selection & management state
  const [activeWbId, setActiveWbId] = useState<string>(() => config.workbenches[0]?.id ?? '')
  const [creatingWb, setCreatingWb] = useState(false)
  const [newWbName, setNewWbName] = useState('')
  const [newWbIcon, setNewWbIcon] = useState<WorkbenchIconId>('database')
  const [editingMetaWbId, setEditingMetaWbId] = useState<string | null>(null)
  const [editWbName, setEditWbName] = useState('')
  const [editWbIcon, setEditWbIcon] = useState<WorkbenchIconId>('workbench')
  const [confirmDeleteWbId, setConfirmDeleteWbId] = useState<string | null>(null)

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

  // Keep activeWbId pointing to an existing workbench
  useEffect(() => {
    if (config.workbenches.length === 0) {
      if (activeWbId !== '') setActiveWbId('')
      return
    }
    if (!config.workbenches.some((wb) => wb.id === activeWbId)) {
      setActiveWbId(config.workbenches[0].id)
    }
  }, [config.workbenches, activeWbId])

  const activeWbIndex = useMemo(
    () => config.workbenches.findIndex((wb) => wb.id === activeWbId),
    [config.workbenches, activeWbId],
  )
  const activeWb: WorkbenchProfile | undefined =
    activeWbIndex >= 0 ? config.workbenches[activeWbIndex] : config.workbenches[0]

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
    () => activeWb?.workspaces.find((w) => w.workspaceId === selectedWsId),
    [activeWb, selectedWsId],
  )

  const existingItemsSig = useMemo(
    () => (existingWsConfig ? existingWsConfig.items.map((i) => i.id).join('|') : ''),
    [existingWsConfig],
  )

  // Auto-sync picker checkboxes with already-configured items for the selected workbench & workspace
  useEffect(() => {
    const sess = new Set<string>()
    const files = new Set<string>()
    const folders = new Set<string>()
    if (existingWsConfig) {
      for (const item of existingWsConfig.items) {
        if (item.kind === 'session') sess.add(item.target)
        else if (item.kind === 'file') files.add(item.target)
        else if (item.kind === 'folder') folders.add(item.target)
      }
    }
    setPickedSessions(sess)
    setPickedFiles(files)
    setPickedFolders(folders)
  }, [activeWb?.id, selectedWsId, existingItemsSig])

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

  const persistWorkbenches = useCallback(async (nextWorkbenches: WorkbenchProfile[], msg?: string) => {
    try {
      await workbenchStore.saveWorkbenches(nextWorkbenches)
      if (msg) setNotice(msg)
    } catch (err) {
      setNotice(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])

  const updateActiveWb = useCallback(
    async (updater: (wb: WorkbenchProfile) => WorkbenchProfile, msg?: string) => {
      if (!activeWb) return
      const next = config.workbenches.map((wb) => (wb.id === activeWb.id ? updater(wb) : wb))
      await persistWorkbenches(next, msg)
    },
    [activeWb, config.workbenches, persistWorkbenches],
  )

  const handleSelectWorkbench = (wbId: string) => {
    setActiveWbId(wbId)
    setEditingWsId(null)
    setEditingMetaWbId(null)
    setConfirmDeleteWbId(null)
    setNotice(null)
  }

  const handleCreateWorkbench = async () => {
    const trimmed = newWbName.trim()
    if (!trimmed) return
    const newProfile: WorkbenchProfile = {
      id: makeWorkbenchId(),
      name: trimmed.slice(0, 40),
      icon: newWbIcon,
      showSchedule: false,
      workspaces: [],
    }
    const next = [...config.workbenches, newProfile]
    await persistWorkbenches(next, `已新建工作台「${newProfile.name}」，已同步添加到左侧主菜单`)
    setActiveWbId(newProfile.id)
    setCreatingWb(false)
    setNewWbName('')
    setNewWbIcon('database')
    setEditingWsId(null)
    setPickedSessions(new Set())
    setPickedFiles(new Set())
    setPickedFolders(new Set())
  }

  const handleStartEditMeta = (wb: WorkbenchProfile) => {
    setEditingMetaWbId(wb.id)
    setEditWbName(wb.name)
    setEditWbIcon(wb.icon)
    setConfirmDeleteWbId(null)
  }

  const handleSaveMeta = async () => {
    if (!editingMetaWbId) return
    const trimmed = editWbName.trim()
    if (!trimmed) return
    const next = config.workbenches.map((wb) =>
      wb.id === editingMetaWbId ? { ...wb, name: trimmed.slice(0, 40), icon: editWbIcon } : wb,
    )
    setEditingMetaWbId(null)
    await persistWorkbenches(next, `已更新工作台「${trimmed}」名称与图标`)
  }

  const handleMoveWorkbench = async (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || toIdx < 0 || toIdx >= config.workbenches.length) return
    const next = moveArrayItem(config.workbenches, fromIdx, toIdx)
    await persistWorkbenches(next, '已调整左侧菜单工作台顺序')
  }

  const handleDeleteWorkbench = async (wbId: string) => {
    const target = config.workbenches.find((w) => w.id === wbId)
    const next = config.workbenches.filter((w) => w.id !== wbId)
    setConfirmDeleteWbId(null)
    setEditingMetaWbId(null)
    setEditingWsId(null)
    await persistWorkbenches(next, target ? `已删除工作台「${target.name}」` : undefined)
    if (activeWbId === wbId) {
      setActiveWbId(next[0]?.id ?? '')
    }
  }

  const handleWorkspaceChange = (nextWsId: string) => {
    setSelectedWsId(nextWsId)
    setEditingWsId(null)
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

  const handleToggleSchedule = async (checked: boolean) => {
    await updateActiveWb((wb) => ({ ...wb, showSchedule: checked }))
  }

  const handleAddOrUpdateWorkspace = async () => {
    if (!selectedWs || !activeWb) return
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

    const existing = activeWb.workspaces.find((w) => w.workspaceId === selectedWs.id)

    let nextWorkspaces: WorkbenchWorkspaceConfig[]
    let msg: string
    if (existing) {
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
      nextWorkspaces = activeWb.workspaces.map((w) =>
        w.workspaceId === selectedWs.id
          ? { ...w, cachedTitle: selectedWs.title, cachedPath: selectedWs.path, items: mergedItems }
          : w,
      )
      setEditingWsId(null)
      msg = `已更新工作空间「${selectedWs.title}」的展示项（共 ${mergedItems.length} 项）`
    } else {
      const newEntry: WorkbenchWorkspaceConfig = {
        workspaceId: selectedWs.id,
        cachedTitle: selectedWs.title,
        cachedPath: selectedWs.path,
        items: [...sessionItems, ...fileItems, ...folderItems],
      }
      nextWorkspaces = [...activeWb.workspaces, newEntry]
      msg = `已添加工作空间「${selectedWs.title}」到「${activeWb.name}」`
    }

    await updateActiveWb((wb) => ({ ...wb, workspaces: nextWorkspaces }), msg)
  }

  const handleEditWorkspace = (wsCfg: WorkbenchWorkspaceConfig) => {
    setSelectedWsId(wsCfg.workspaceId)
    setEditingWsId(wsCfg.workspaceId)
    setNotice(`已定位至「${wsCfg.cachedTitle || wsCfg.workspaceId}」，调整上方勾选后点击「保存更新」即可`)
  }

  const handleRemoveWorkspace = async (workspaceId: string) => {
    if (!activeWb) return
    const nextWorkspaces = activeWb.workspaces.filter((w) => w.workspaceId !== workspaceId)
    if (editingWsId === workspaceId) {
      setEditingWsId(null)
      setPickedSessions(new Set())
      setPickedFiles(new Set())
      setPickedFolders(new Set())
    }
    await updateActiveWb((wb) => ({ ...wb, workspaces: nextWorkspaces }))
  }

  const handleRemoveItem = async (workspaceId: string, itemId: string) => {
    if (!activeWb) return
    const nextWorkspaces = activeWb.workspaces.map((w) =>
      w.workspaceId === workspaceId ? { ...w, items: w.items.filter((i) => i.id !== itemId) } : w,
    )
    await updateActiveWb((wb) => ({ ...wb, workspaces: nextWorkspaces }))
  }

  const handleMoveWorkspace = async (fromIdx: number, toIdx: number) => {
    if (!activeWb || fromIdx === toIdx) return
    const nextWorkspaces = moveArrayItem(activeWb.workspaces, fromIdx, toIdx)
    await updateActiveWb((wb) => ({ ...wb, workspaces: nextWorkspaces }))
  }

  const handleMoveChild = async (workspaceId: string, fromIdx: number, toIdx: number) => {
    if (!activeWb || fromIdx === toIdx) return
    const nextWorkspaces = activeWb.workspaces.map((w) =>
      w.workspaceId === workspaceId ? { ...w, items: moveArrayItem(w.items, fromIdx, toIdx) } : w,
    )
    await updateActiveWb((wb) => ({ ...wb, workspaces: nextWorkspaces }))
  }

  const handleCommitTodo = useCallback(async (workspaceId: string, relPath: string, nextCount: number) => {
    try {
      const existing = workbenchStore.getSnapshot().config.todos[makeTodoKey(workspaceId, relPath)]
      await workbenchStore.setTodo({
        workspaceId,
        path: relPath,
        count: nextCount,
        note: nextCount > 0 ? existing?.note : undefined,
      })
      setNotice(nextCount > 0 ? `已将「${relPath}」的待办事项设为 ${nextCount}` : `已清除「${relPath}」的待办事项`)
    } catch (err) {
      setNotice(`更新待办失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])

  const totalPicked = pickedSessions.size + pickedFiles.size + pickedFolders.size

  return (
    <div className="dsh-wb-settings" data-testid="workbench-settings">
      <div className="dsh-wb-banner">
        在此页面可自定义添加多个独立工作台（如「数据治理工作台」「视频剪辑工作台」），每个工作台都会独立显示在左侧主菜单中并拥有各自的配置。文件与文件夹的待办事项既可由大模型通过内置工具 <code>workbench_set_todo</code> 或 API 自动更新，也可在下方「已配置展示列表」中手动设置。
      </div>

      {/* Office document viewer / editor engine */}
      <div className="dsh-wb-card" data-testid="wb-office-engine-card">
        <div className="dsh-wb-row-between">
          <div>
            <h3 className="dsh-wb-card-title">Office 文档渲染与编辑引擎（全局设置）</h3>
            <p className="dsh-wb-card-sub">
              选择工作台打开 Word / Excel / PPT 文件时使用的渲染引擎。默认使用宿主内置只读方案，也可启用已安装的 <code>dsh-fast-office</code> 插件获得在线编辑与保存能力。
            </p>
          </div>
          <span
            className="dsh-wb-status-badge"
            data-state={fastOfficeDetected ? 'ready' : 'missing'}
            data-testid="wb-fast-office-status"
          >
            {fastOfficeDetected ? '已检测到 dsh-fast-office' : '未检测到 dsh-fast-office'}
          </span>
        </div>

        <div className="dsh-wb-engine-grid" role="radiogroup" aria-label="Office 文档渲染与编辑引擎">
          <button
            type="button"
            role="radio"
            aria-checked={officeEngine === 'builtin'}
            className="dsh-wb-engine-option"
            data-selected={officeEngine === 'builtin'}
            disabled={saving}
            onClick={() => void handleSelectOfficeEngine('builtin')}
            data-testid="wb-engine-builtin"
          >
            <div className="dsh-wb-engine-option-head">
              <span className="dsh-wb-engine-radio" data-selected={officeEngine === 'builtin'} />
              <span className="dsh-wb-engine-title">内置引擎（默认，只读预览）</span>
            </div>
            <p className="dsh-wb-engine-desc">
              使用宿主内置 OfficeKit 引擎转换 Word / PPT，前端使用 SheetJS（xlsx）解析渲染 Excel 表格。轻量稳定，不依赖第三方 Office 插件。
            </p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={officeEngine === 'fast-office'}
            className="dsh-wb-engine-option"
            data-selected={officeEngine === 'fast-office'}
            disabled={saving}
            onClick={() => void handleSelectOfficeEngine('fast-office')}
            data-testid="wb-engine-fast-office"
          >
            <div className="dsh-wb-engine-option-head">
              <span className="dsh-wb-engine-radio" data-selected={officeEngine === 'fast-office'} />
              <span className="dsh-wb-engine-title">集成 dsh-fast-office 套件（支持在线编辑）</span>
            </div>
            <p className="dsh-wb-engine-desc">
              调用已安装的 <code>dsh-fast-office</code>（OnlyOffice 内核）打开 Word / Excel / PPT，支持快速预览、在线编辑与写回保存。若插件未启用或工作空间无会话，将自动降级为内置只读预览。
            </p>
          </button>
        </div>
      </div>

      {/* 0. Multi-workbench switcher & manager */}
      <div className="dsh-wb-card" data-testid="wb-profile-manager">
        <div className="dsh-wb-row-between">
          <div>
            <h3 className="dsh-wb-card-title">我的工作台列表（左侧主菜单项）</h3>
            <p className="dsh-wb-card-sub">
              点击切换要配置的工作台，支持新建、重命名、更换图标、调整左侧菜单顺序及删除。
            </p>
          </div>
          <button
            type="button"
            className="dsh-wb-btn dsh-wb-btn-primary dsh-wb-btn-sm"
            onClick={() => {
              setCreatingWb((v) => !v)
              setEditingMetaWbId(null)
              setConfirmDeleteWbId(null)
            }}
            data-testid="wb-new-profile-btn"
          >
            {creatingWb ? '取消新建' : '+ 新建工作台'}
          </button>
        </div>

        {/* Create new workbench inline form */}
        {creatingWb && (
          <div className="dsh-wb-meta-form" data-testid="wb-create-form">
            <div className="dsh-wb-meta-row">
              <span
                className="dsh-wb-icon-preview"
                title={`当前图标：${WORKBENCH_ICON_META.find((i) => i.id === newWbIcon)?.label ?? newWbIcon}`}
              >
                <WorkbenchIcon icon={newWbIcon} size={16} />
              </span>
              <input
                type="text"
                className="dsh-wb-input"
                placeholder="输入工作台名称（如：数据治理工作台、视频剪辑工作台）"
                value={newWbName}
                maxLength={40}
                onChange={(e) => setNewWbName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newWbName.trim()) void handleCreateWorkbench()
                }}
                autoFocus
                data-testid="wb-new-name-input"
              />
              <button
                type="button"
                className="dsh-wb-btn dsh-wb-btn-primary dsh-wb-btn-sm"
                disabled={!newWbName.trim() || saving}
                onClick={() => void handleCreateWorkbench()}
                data-testid="wb-create-confirm-btn"
              >
                创建
              </button>
            </div>
            <div className="dsh-wb-icon-picker-label">
              选择左侧菜单图标（当前：{WORKBENCH_ICON_META.find((i) => i.id === newWbIcon)?.label ?? newWbIcon}）
            </div>
            <div className="dsh-wb-icon-picker">
              {WORKBENCH_ICON_META.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="dsh-wb-icon-option"
                  data-selected={newWbIcon === item.id}
                  onClick={() => setNewWbIcon(item.id)}
                  title={`选择「${item.label}」图标`}
                >
                  <WorkbenchIcon icon={item.id} size={15} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Workbench tab pills */}
        {config.workbenches.length === 0 ? (
          <div className="dsh-wb-tree-hint" style={{ padding: '14px 8px', textAlign: 'center' }}>
            当前没有任何工作台，点击右上角「+ 新建工作台」即可添加。
          </div>
        ) : (
          <div className="dsh-wb-tabs" data-testid="wb-profile-tabs">
            {config.workbenches.map((wb) => {
              const isActive = wb.id === activeWb?.id
              return (
                <button
                  key={wb.id}
                  type="button"
                  className="dsh-wb-tab"
                  data-active={isActive}
                  onClick={() => handleSelectWorkbench(wb.id)}
                  data-testid={`wb-tab-${wb.id}`}
                >
                  <WorkbenchIcon icon={wb.icon} size={14} />
                  <span className="dsh-wb-tab-name">{wb.name}</span>
                  <span className="dsh-wb-tab-count">{wb.workspaces.length}</span>
                </button>
              )
            })}
          </div>
        )}

        {/* Active workbench metadata actions */}
        {activeWb && (
          <div className="dsh-wb-active-bar">
            {editingMetaWbId === activeWb.id ? (
              <div className="dsh-wb-meta-form" style={{ width: '100%' }}>
                <div className="dsh-wb-meta-row">
                  <span
                    className="dsh-wb-icon-preview"
                    title={`当前图标：${WORKBENCH_ICON_META.find((i) => i.id === editWbIcon)?.label ?? editWbIcon}`}
                  >
                    <WorkbenchIcon icon={editWbIcon} size={16} />
                  </span>
                  <input
                    type="text"
                    className="dsh-wb-input"
                    value={editWbName}
                    maxLength={40}
                    onChange={(e) => setEditWbName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && editWbName.trim()) void handleSaveMeta()
                    }}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="dsh-wb-btn dsh-wb-btn-primary dsh-wb-btn-sm"
                    disabled={!editWbName.trim() || saving}
                    onClick={() => void handleSaveMeta()}
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    className="dsh-wb-btn dsh-wb-btn-sm"
                    onClick={() => setEditingMetaWbId(null)}
                  >
                    取消
                  </button>
                </div>
                <div className="dsh-wb-icon-picker-label">
                  选择左侧菜单图标（当前：{WORKBENCH_ICON_META.find((i) => i.id === editWbIcon)?.label ?? editWbIcon}）
                </div>
                <div className="dsh-wb-icon-picker">
                  {WORKBENCH_ICON_META.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="dsh-wb-icon-option"
                      data-selected={editWbIcon === item.id}
                      onClick={() => setEditWbIcon(item.id)}
                      title={`选择「${item.label}」图标`}
                    >
                      <WorkbenchIcon icon={item.id} size={15} />
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="dsh-wb-row-between" style={{ width: '100%' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <WorkbenchIcon icon={activeWb.icon} size={16} />
                  <span style={{ fontWeight: 600, fontSize: 13.5 }}>正在配置：{activeWb.name}</span>
                  <span className="dsh-wb-pill">菜单第 {activeWbIndex + 1} 项</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="dsh-wb-btn dsh-wb-btn-sm"
                    disabled={activeWbIndex <= 0 || saving}
                    onClick={() => void handleMoveWorkbench(activeWbIndex, activeWbIndex - 1)}
                    title="在左侧主菜单中上移"
                  >
                    ← 左移
                  </button>
                  <button
                    type="button"
                    className="dsh-wb-btn dsh-wb-btn-sm"
                    disabled={activeWbIndex < 0 || activeWbIndex >= config.workbenches.length - 1 || saving}
                    onClick={() => void handleMoveWorkbench(activeWbIndex, activeWbIndex + 1)}
                    title="在左侧主菜单中下移"
                  >
                    右移 →
                  </button>
                  <button
                    type="button"
                    className="dsh-wb-btn dsh-wb-btn-sm"
                    onClick={() => handleStartEditMeta(activeWb)}
                  >
                    重命名 / 图标
                  </button>
                  {confirmDeleteWbId === activeWb.id ? (
                    <>
                      <button
                        type="button"
                        className="dsh-wb-btn dsh-wb-btn-sm dsh-wb-btn-danger"
                        disabled={saving}
                        onClick={() => void handleDeleteWorkbench(activeWb.id)}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        className="dsh-wb-btn dsh-wb-btn-sm"
                        onClick={() => setConfirmDeleteWbId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="dsh-wb-btn dsh-wb-btn-sm dsh-wb-btn-danger"
                      onClick={() => setConfirmDeleteWbId(activeWb.id)}
                    >
                      删除工作台
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {activeWb && (
        <>
          {/* 1. Schedule toggle (per-workbench) */}
          <div className="dsh-wb-card">
            <div className="dsh-wb-row-between">
              <div>
                <h3 className="dsh-wb-card-title">是否展示定时任务</h3>
                <p className="dsh-wb-card-sub">
                  开启后，将在「{activeWb.name}」目录树的最顶部第一项引入完整定时任务视图。
                </p>
              </div>
              <label className="dsh-wb-switch">
                <input
                  type="checkbox"
                  checked={activeWb.showSchedule}
                  onChange={(e) => void handleToggleSchedule(e.target.checked)}
                  data-testid="wb-toggle-schedule"
                />
                <span>{activeWb.showSchedule ? '已开启' : '已关闭'}</span>
              </label>
            </div>
          </div>

          {/* 2. Workspace content builder */}
          <div className="dsh-wb-card">
            <div className="dsh-wb-row-between">
              <div>
                <h3 className="dsh-wb-card-title">工作空间内容配置</h3>
                <p className="dsh-wb-card-sub">
                  为「{activeWb.name}」选择工作空间，再多选其下的大模型会话、文件或文件夹。
                </p>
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

            {existingWsConfig && (
              <div className="dsh-wb-warn-box">
                当前工作空间「{selectedWs?.title}」已在「{activeWb.name}」中，已添加的会话、文件与文件夹已默认勾选；直接勾选或取消勾选后点击「保存更新」即可同步。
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
                disabled={!selectedWs || saving || (!existingWsConfig && totalPicked === 0)}
                onClick={() => void handleAddOrUpdateWorkspace()}
                data-testid="wb-add-btn"
              >
                {existingWsConfig
                  ? `保存更新 (${totalPicked})`
                  : `添加到「${activeWb.name}」(${totalPicked})`}
              </button>
            </div>
          </div>

          {/* 3. Configured list with 2-level drag & drop + manual todo inputs */}
          <div className="dsh-wb-card">
            <div className="dsh-wb-row-between">
              <div>
                <h3 className="dsh-wb-card-title">已配置展示列表（支持一/二级拖拽排序与待办设置）</h3>
                <p className="dsh-wb-card-sub">
                  拖动工作空间卡片可调整一级顺序；拖动子项可调整显示顺序；文件与文件夹可直接输入待办事项个数（0 或留空即清除）。
                </p>
              </div>
              {loading && !loaded && <span style={{ fontSize: 12 }}>加载中...</span>}
            </div>

            {activeWb.workspaces.length === 0 ? (
              <div className="dsh-wb-tree-hint" style={{ padding: '16px 8px', textAlign: 'center' }}>
                「{activeWb.name}」暂未添加任何工作空间，请从上方选择工作空间与内容后点击添加。
              </div>
            ) : (
              <div className="dsh-wb-ws-list" data-testid="wb-configured-list">
                {activeWb.workspaces.map((wsCfg, wsIndex) => {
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
                          disabled={wsIndex === activeWb.workspaces.length - 1}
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

                            const todoEntry =
                              item.kind !== 'session'
                                ? config.todos[makeTodoKey(wsCfg.workspaceId, item.target)]
                                : undefined
                            const folderStats =
                              item.kind === 'folder'
                                ? computeFolderTodoStats(config.todos, wsCfg.workspaceId, item.target)
                                : undefined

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
                                {item.kind !== 'session' && (
                                  <InlineTodoInput
                                    workspaceId={wsCfg.workspaceId}
                                    relPath={item.target}
                                    ownCount={todoEntry?.count ?? 0}
                                    ownNote={todoEntry?.note}
                                    childrenCount={folderStats?.childrenCount}
                                    disabled={saving}
                                    onCommit={handleCommitTodo}
                                  />
                                )}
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
        </>
      )}
    </div>
  )
}
