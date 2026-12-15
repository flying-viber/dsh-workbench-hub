import React, { useEffect, useState } from 'react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { IconSession } from '../icons.js'

function computeConversationPhase(
  session: { blank?: boolean; awaitingFirstTurn?: boolean; running?: boolean; promptAttempted?: boolean },
  conversation: { activeTargets?: { size: number } },
): 'active' | 'engaging' | 'blank' {
  if ((conversation.activeTargets?.size ?? 0) > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running) {
    return 'active'
  }
  return session.promptAttempted ? 'engaging' : 'blank'
}

interface SessionsServiceLike {
  retain: (target: string, options: { source: string }) => SessionReference
}

export interface WorkbenchConversationSlotProps {
  sessionId?: string
  useSession: <T>(selector: (snapshot: { openState?: string; blank?: boolean; pendingInteraction?: unknown } | undefined) => T) => T
  useSessions: <T>(selector: (snapshot: { byId: Record<string, { title?: string; blank?: boolean; cwd?: string }> }) => T) => T
  useConversation: <T>(selector: (snapshot: unknown) => T) => T
  renderFactorySlot: (name: string, props: Record<string, unknown>, options?: Record<string, unknown>) => React.ReactNode
  workspaceTitle?: string
  onOpenInMain?: (sessionId: string) => void
}

export function WorkbenchConversationSlot(props: WorkbenchConversationSlotProps) {
  const { sessionId, useSession, useSessions, useConversation, renderFactorySlot, workspaceTitle, onOpenInMain } = props
  const session = useSession((s) => s)
  const conversation = useConversation((s) => s)
  const summary = useSessions((s) => (sessionId ? s.byId[sessionId] : undefined))

  const shellPhase =
    session === undefined || conversation === undefined
      ? 'blank'
      : computeConversationPhase(session as never, conversation as never)
  const openState = session?.openState
  const summaryBlank = summary?.blank
  const settling =
    sessionId !== undefined && shellPhase === 'blank' && openState === 'loading' && summaryBlank !== true
  const hero = sessionId === undefined || (shellPhase === 'blank' && (openState === 'open' || summaryBlank === true))
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  const title = summary?.title?.trim() || (sessionId ? `会话 ${sessionId.replace(/^session-/, '').slice(0, 8)}` : '会话')

  return (
    <div className="dsh-wb-conv-wrap" data-testid="wb-conversation-view">
      <div className="dsh-wb-conv-header">
        <div className="dsh-wb-conv-header-left">
          <IconSession size={15} />
          <span className="dsh-wb-conv-title" title={title}>{title}</span>
          {workspaceTitle && <span className="dsh-wb-conv-ws">{workspaceTitle}</span>}
        </div>
        {sessionId && onOpenInMain && (
          <button
            type="button"
            className="dsh-wb-btn dsh-wb-btn-sm"
            onClick={() => onOpenInMain(sessionId)}
            title="在主会话视图中打开此对话"
          >
            在对话页打开
          </button>
        )}
      </div>
      <div className="dsh-wb-conv-body">
        {renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, {})}
      </div>
    </div>
  )
}

export interface ConversationHostViewProps {
  sessionId: string
  workspaceTitle?: string
  slotName?: string
  sessionsService: SessionsServiceLike
  SessionProvider: React.ComponentType<{ session?: SessionReference; children?: React.ReactNode }>
  renderSlot: (key: string, owner: Record<string, unknown>) => React.ReactNode
  onOpenInMain?: (sessionId: string) => void
}

export function ConversationHostView({
  sessionId,
  workspaceTitle,
  slotName = 'workbench.conversation',
  sessionsService,
  SessionProvider,
  renderSlot,
  onOpenInMain,
}: ConversationHostViewProps) {
  const [sessionRef, setSessionRef] = useState<SessionReference | undefined>(undefined)
  const [retainError, setRetainError] = useState<string | null>(null)

  useEffect(() => {
    let ref: SessionReference | undefined
    let disposed = false
    setRetainError(null)
    try {
      ref = sessionsService.retain(sessionId, { source: 'workbench' })
      setSessionRef(ref)
    } catch (err) {
      if (!disposed) {
        setSessionRef(undefined)
        setRetainError(err instanceof Error ? err.message : String(err))
      }
    }
    return () => {
      disposed = true
      try {
        ref?.release()
      } catch {
        // Ignore release error
      }
    }
  }, [sessionId, sessionsService])

  if (retainError) {
    return (
      <div className="dsh-wb-empty" data-testid="wb-conversation-error">
        <p className="dsh-wb-empty-title">无法加载会话</p>
        <p className="dsh-wb-empty-desc">会话（{sessionId}）可能已被删除或暂不可用：{retainError}</p>
      </div>
    )
  }

  if (!sessionRef) {
    return (
      <div className="dsh-wb-empty">
        <p className="dsh-wb-empty-desc">正在加载会话...</p>
      </div>
    )
  }

  return (
    <SessionProvider session={sessionRef}>
      {renderSlot(slotName, { workspaceTitle, onOpenInMain })}
    </SessionProvider>
  )
}
