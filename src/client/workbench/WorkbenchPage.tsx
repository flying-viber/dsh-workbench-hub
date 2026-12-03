import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkbenchValidationResponse } from '../../shared/types.js'
import { fetchHostWorkspaces, validateWorkbenchPaths, workbenchStore } from '../api.js'
import { ConversationHostView } from './ConversationHostView.js'
import { FilePreviewHostView } from './FilePreviewHostView.js'
import { ScheduleHostView } from './ScheduleHostView.js'
import { selectionKeyForItem, WorkbenchTree, type SelectedTreeNode } from './WorkbenchTree.js'

interface WorkspaceListItemLike {
  workspaceId: string
  title: string
  path?: string
  sessionIds: readonly string[]
}

export interface WorkbenchPageProps {
  useWorkspaces: <T>(selector: (state: { items: readonly WorkspaceListItemLike[]; archivedSessionIds?: readonly string[] }) => T) => T
  useSessions: <T>(selector: (state: { byId: Record<string, { id: string; title?: string; blank?: boolean; cwd?: string }> }) => T) => T
  SessionProvider: React.ComponentType<{ session?: SessionReference; children?: React.ReactNode }>
  renderSlot: (key: string, owner: Record<string, unknown>) => React.ReactNode
  renderFactorySlot: unknown
  sessionsService: { retain: (target: string, options: { source: string }) => SessionReference }
  uiWorkspace?: { openSession?: (sessionId: string) => void }
  slots: {
    entriesOfSlot: (key: string) => readonly never[]
    subscribe: (key: string, fn: () => void) => () => void
  }
  locale: {
    bind: (ns: string) => (key: string, params?: Record<string, unknown>) => string
    getSnapshot: () => { revision: number }
    subscribe: (fn: () => void) => () => void
  }
  openSettings?: () => void
  [extra: string]: unknown
}

export function WorkbenchPage(props: WorkbenchPageProps) {
  const {
    useWorkspaces,
    useSessions,
    SessionProvider,
    renderSlot,
    renderFactorySlot,
    sessionsService,
    uiWorkspace,
    slots,
    locale,
    openSettings,
    ...restStandardProps
  } = props

  const storeSnap = useSyncExternalStore(workbenchStore.subscribe, workbenchStore.getSnapshot)
  const { config, loaded } = storeSnap

  const clientWorkspaces = useWorkspaces((s) => s.items)
  const archivedIds = useWorkspaces((s) => s.archivedSessionIds ?? [])
  const sessionsById = useSessions((s) => s.byId)

  const [hostWorkspaces, setHostWorkspaces] = useState<Record<string, { id: string; title: string; path: string; sessionIds: string[] }>>({})
  const [validation, setValidation] = useState<WorkbenchValidationResponse | null>(null)
  const [selected, setSelected] = useState<SelectedTreeNode | null>(null)
  const [treeWidth, setTreeWidth] = useState(268)
  const [draggingResizer, setDraggingResizer] = useState(false)
  const dragStartRef = useRef<{ x: number; w: number } | null>(null)

  useEffect(() => {
    void workbenchStore.ensureLoaded()
    void fetchHostWorkspaces()
      .then((list) => {
        const map: Record<string, { id: string; title: string; path: string; sessionIds: string[] }> = {}
        for (const ws of list) {
          map[ws.id] = {
            id: ws.id,
            title: ws.title === 'default-workspace' ? '默认工作空间' : ws.title,
            path: ws.path,
            sessionIds: ws.sessionIds,
          }
        }
        setHostWorkspaces(map)
      })
      .catch(() => {})
  }, [])

  const workspacesById = useMemo(() => {
    const map: Record<string, { id: string; title: string; path: string; sessionIds: string[] }> = { ...hostWorkspaces }
    for (const cw of clientWorkspaces) {
      const prev = map[cw.workspaceId]
      map[cw.workspaceId] = {
        id: cw.workspaceId,
        title: cw.title === 'default-workspace' ? '默认工作空间' : cw.title,
        path: cw.path ?? prev?.path ?? '',
        sessionIds: cw.sessionIds.length > 0 ? [...cw.sessionIds] : prev?.sessionIds ?? [],
      }
    }
    return map
  }, [hostWorkspaces, clientWorkspaces])

  const archivedSet = useMemo(() => new Set(archivedIds), [archivedIds])

  // Validate configured workspaces & file/folder paths against Host disk state
  useEffect(() => {
    if (!loaded || config.workspaces.length === 0) {
      setValidation(null)
      return
    }
    let cancelled = false
    const payload = {
      workspaces: config.workspaces.map((ws) => ({
        workspaceId: ws.workspaceId,
        paths: ws.items
          .filter((i): i is { id: string; kind: 'file' | 'folder'; target: string } => i.kind === 'file' || i.kind === 'folder')
          .map((i) => ({ kind: i.kind, target: i.target })),
      })),
    }
    void validateWorkbenchPaths(payload)
      .then((res) => {
        if (!cancelled) setValidation(res)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [loaded, config])

  // Determine first selectable item in strict tree order
  const firstDefaultNode = useMemo<SelectedTreeNode | null>(() => {
    if (!loaded) return null
    if (config.showSchedule) {
      return { kind: 'schedule', key: 'schedule' }
    }
    for (const wsCfg of config.workspaces) {
      const liveWs = workspacesById[wsCfg.workspaceId]
      const valState = validation?.workspaces[wsCfg.workspaceId]
      const wsInvalid = !liveWs || valState === 'missing' || valState === 'missing-dir'
      if (wsInvalid) continue

      for (const item of wsCfg.items) {
        if (item.kind === 'session') {
          const validSession =
            Boolean(sessionsById[item.target]) &&
            liveWs.sessionIds.includes(item.target) &&
            !archivedSet.has(item.target)
          if (validSession) {
            return {
              kind: 'session',
              key: selectionKeyForItem(wsCfg.workspaceId, 'session', item.target),
              workspaceId: wsCfg.workspaceId,
              sessionId: item.target,
              workspaceTitle: liveWs.title,
            }
          }
        } else if (item.kind === 'file') {
          const pathOk = validation?.paths[wsCfg.workspaceId]?.[item.target] !== false
          if (pathOk) {
            return {
              kind: 'file',
              key: selectionKeyForItem(wsCfg.workspaceId, 'file', item.target),
              workspaceId: wsCfg.workspaceId,
              path: item.target,
            }
          }
        }
      }
    }
    return null
  }, [loaded, config, workspacesById, sessionsById, archivedSet, validation])

  // Auto-select first valid item on entry or when selected item becomes absent from config
  useEffect(() => {
    if (!loaded) return
    if (!selected) {
      if (firstDefaultNode) setSelected(firstDefaultNode)
      return
    }
    if (selected.kind === 'schedule' && !config.showSchedule) {
      setSelected(firstDefaultNode)
      return
    }
    if (selected.kind === 'session') {
      const ws = config.workspaces.find((w) => w.workspaceId === selected.workspaceId)
      const stillInConfig = ws?.items.some((i) => i.kind === 'session' && i.target === selected.sessionId)
      if (!stillInConfig) setSelected(firstDefaultNode)
    }
  }, [loaded, selected, config, firstDefaultNode])

  // Tree width resizer
  useEffect(() => {
    if (!draggingResizer) return
    const onMove = (e: MouseEvent) => {
      if (!dragStartRef.current) return
      const nextW = Math.min(460, Math.max(190, dragStartRef.current.w + (e.clientX - dragStartRef.current.x)))
      setTreeWidth(nextW)
    }
    const onUp = () => {
      setDraggingResizer(false)
      dragStartRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [draggingResizer])

  const standardPropsForSchedule = useMemo(() => {
    const out: Record<string, unknown> = {
      ...restStandardProps,
      useWorkspaces,
      useSessions,
    }
    return out
  }, [restStandardProps, useWorkspaces, useSessions])

  const hasAnyItem = config.showSchedule || config.workspaces.length > 0

  if (loaded && !hasAnyItem) {
    return (
      <div className="dsh-wb-root" data-testid="workbench-empty-state">
        <div className="dsh-wb-empty">
          <p className="dsh-wb-empty-title">工作台尚未配置展示内容</p>
          <p className="dsh-wb-empty-desc">
            请在「系统设置 → 工作台设置」中开启定时任务，或添加需要聚合展示的工作空间、大模型会话、文件与文件夹。
          </p>
          {openSettings && (
            <button type="button" className="dsh-wb-btn dsh-wb-btn-primary" onClick={openSettings}>
              前往工作台设置
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="dsh-wb-root" data-testid="workbench-page">
      <div className="dsh-wb-tree-pane" style={{ width: treeWidth }}>
        <WorkbenchTree
          config={config}
          workspacesById={workspacesById}
          sessionsById={sessionsById}
          archivedSessionIds={archivedSet}
          validation={validation}
          selected={selected}
          onSelect={setSelected}
        />
      </div>

      <div
        className="dsh-wb-resizer"
        data-dragging={draggingResizer}
        onMouseDown={(e) => {
          dragStartRef.current = { x: e.clientX, w: treeWidth }
          setDraggingResizer(true)
        }}
      />

      <div className="dsh-wb-main-pane" data-testid="wb-main-pane">
        {!selected ? (
          <div className="dsh-wb-empty">
            <p className="dsh-wb-empty-title">选择左侧项目开始</p>
            <p className="dsh-wb-empty-desc">点击左侧目录树中的定时任务、大模型会话或文件即可在此处预览与交互。</p>
          </div>
        ) : selected.kind === 'schedule' ? (
          <ScheduleHostView
            slots={slots}
            locale={locale}
            standardProps={standardPropsForSchedule}
            renderFactorySlot={renderFactorySlot}
          />
        ) : selected.kind === 'session' ? (
          <ConversationHostView
            key={selected.sessionId}
            sessionId={selected.sessionId}
            workspaceTitle={selected.workspaceTitle}
            sessionsService={sessionsService}
            SessionProvider={SessionProvider}
            renderSlot={renderSlot}
            onOpenInMain={(sid) => uiWorkspace?.openSession?.(sid)}
          />
        ) : selected.invalid ? (
          <div className="dsh-wb-empty" data-testid="wb-invalid-resource">
            <p className="dsh-wb-empty-title">资源已失效</p>
            <p className="dsh-wb-empty-desc">
              文件「{selected.path}」或所属工作空间在磁盘中已被删除或移动。可在「工作台设置」中清理该项。
            </p>
          </div>
        ) : (
          <FilePreviewHostView
            key={`${selected.workspaceId}:${selected.path}`}
            workspaceId={selected.workspaceId}
            path={selected.path}
          />
        )}
      </div>
    </div>
  )
}
