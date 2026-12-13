import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import React from 'react'
import { DEFAULT_WORKBENCH_ID, type WorkbenchProfile } from '../shared/types.js'
import { workbenchStore } from './api.js'
import { IconWorkbench, WorkbenchIcon } from './icons.js'
import { WorkbenchSettingsSection } from './settings/WorkbenchSettingsSection.js'
import { WorkbenchConversationSlot } from './workbench/ConversationHostView.js'
import { WorkbenchPage } from './workbench/WorkbenchPage.js'
import cssText from './styles.css'

const PLUGIN_ID = 'dsh-workbench-hub'
const SETTINGS_SECTION_ID = 'workbench'
const LOCALE_NS = 'workbench'

const zhLocale = {
  panel: '工作台',
  settingsNav: '工作台设置',
}

const enLocale = {
  panel: 'Workbench',
  settingsNav: 'Workbench',
}

function panelIdFor(workbenchId: string): string {
  return workbenchId === DEFAULT_WORKBENCH_ID ? 'workbench' : `workbench-${workbenchId}`
}

function convSlotNameFor(workbenchId: string): string {
  return workbenchId === DEFAULT_WORKBENCH_ID
    ? 'workbench.conversation'
    : `workbench.conversation.${workbenchId}`
}

function injectStyles(): void {
  if (typeof document === 'undefined') return
  const tagId = `${PLUGIN_ID}/styles.css`
  if (document.querySelector(`style[data-plugin-css=${JSON.stringify(tagId)}]`) !== null) return
  const style = document.createElement('style')
  style.dataset.plugin = PLUGIN_ID
  style.dataset.pluginCss = tagId
  style.textContent = cssText
  document.head.appendChild(style)
}

const EMBED_STORAGE_KEY = 'dsh-workbench:embed-state'

interface EmbedModeState {
  embed: boolean
  workbenchId: string | null
}

function readEmbedModeState(): EmbedModeState {
  if (typeof window === 'undefined') return { embed: false, workbenchId: null }
  try {
    const params = new URLSearchParams(window.location.search)
    let embedParam = params.get('embed')
    let wbParam = params.get('workbench')

    // DSH token exchange redirects via `303 ./`, stripping query params before JS boots.
    // Because OpenMetadata embeds DSH via same-origin reverse proxy, inspect frameElement src directly.
    if (!embedParam && window.frameElement) {
      const frameSrc = window.frameElement.getAttribute('src') || ''
      if (frameSrc) {
        const frameUrl = new URL(frameSrc, window.location.origin)
        embedParam = frameUrl.searchParams.get('embed')
        wbParam = wbParam || frameUrl.searchParams.get('workbench')
      }
    }

    if (embedParam === '1' || embedParam === 'true') {
      const state: EmbedModeState = { embed: true, workbenchId: wbParam || null }
      window.sessionStorage.setItem(EMBED_STORAGE_KEY, JSON.stringify(state))
      return state
    }
    if (embedParam === '0' || embedParam === 'false') {
      window.sessionStorage.removeItem(EMBED_STORAGE_KEY)
      return { embed: false, workbenchId: null }
    }
    // Preserve embed mode across DSH auth/token redirects inside an iframe
    if (window.self !== window.top) {
      const raw = window.sessionStorage.getItem(EMBED_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<EmbedModeState>
        if (parsed.embed) {
          return {
            embed: true,
            workbenchId: wbParam || parsed.workbenchId || null,
          }
        }
      }
    }
  } catch {
    // Ignore storage/URL errors
  }
  return { embed: false, workbenchId: null }
}

interface LayoutServiceLike {
  getSnapshot?: () => {
    panelInfo?: { activePanelId?: string | null }
    layoutInfo?: { sidebar?: number; viewportWidth?: number; narrowExpanded?: boolean }
  }
  selectPanel?: (panelId: string | null) => void
  toggleSidebar?: () => void
  subscribe?: (fn: () => void) => () => void
}

export const inject = ['slots', 'locale', 'sessions']

export function apply(ctx: Context): void {
  injectStyles()

  const embedState = readEmbedModeState()
  let desiredEmbedWorkbenchId: string | null = embedState.workbenchId
  if (embedState.embed && typeof document !== 'undefined') {
    document.documentElement.dataset.dshEmbed = '1'
  }

  const locale = (ctx as unknown as {
    locale: {
      register: (ns: string, dicts: Record<string, Record<string, string>>) => () => void
      bind: (ns: string) => (key: string) => string
      getSnapshot: () => { revision: number }
      subscribe: (fn: () => void) => () => void
    }
  }).locale

  ctx.effect(() => locale.register(LOCALE_NS, { zh: zhLocale, en: enLocale }), 'dsh-workbench: locale')
  const t = locale.bind(LOCALE_NS)

  // Preload workbench config early & connect SSE for real-time LLM todo updates
  void workbenchStore.ensureLoaded()
  ctx.effect(() => workbenchStore.connectEvents(), 'dsh-workbench: sse events')

  const slots = (ctx as unknown as {
    slots: {
      inject: (key: string, cb: () => () => void) => () => void
      register: (options: Record<string, unknown>, comp: React.ComponentType<never>) => () => void
      entriesOfSlot: (key: string) => readonly never[]
      subscribe: (key: string, fn: () => void) => () => void
    }
  }).slots

  const openSettings = () => {
    const trigger = document.querySelector<HTMLElement>(
      'button[aria-haspopup="dialog"][aria-label*="设置"], button[aria-haspopup="dialog"][aria-label*="Settings"]',
    )
    trigger?.click()
  }

  // Dynamic multi-workbench slot registration:
  // - Keep main panels stable by workbench ID so renaming/reordering does not unmount open sessions.
  // - Sync sidebar.panellist entries whenever id/order/name/icon changes.
  ctx.effect(() => {
    const mainDisposers = new Map<string, () => void>()
    let sidebarDisposers: Array<() => void> = []
    let lastSidebarSig = ''

    const disposeSidebar = () => {
      for (const dispose of sidebarDisposers) {
        try {
          dispose()
        } catch {
          // Ignore
        }
      }
      sidebarDisposers = []
    }

    const syncWorkbenches = (workbenches: readonly WorkbenchProfile[]) => {
      const activeIds = new Set(workbenches.map((wb) => wb.id))

      // 1. Remove main panels for deleted workbenches
      for (const [wbId, dispose] of [...mainDisposers.entries()]) {
        if (!activeIds.has(wbId)) {
          mainDisposers.delete(wbId)
          try {
            dispose()
          } catch {
            // Ignore
          }
        }
      }

      // 2. Register main panels + private conversation slots for newly added workbenches
      for (const wb of workbenches) {
        if (mainDisposers.has(wb.id)) continue
        const pId = panelIdFor(wb.id)
        const convSlot = convSlotNameFor(wb.id)
        const dMain = slots.inject('main', () =>
          slots.register(
            {
              name: 'main',
              key: pId,
              children: {
                [convSlot]: {
                  kind: 'single',
                  scope: 'session-maybe',
                },
              },
              inject: () => ({
                workbenchId: wb.id,
                conversationSlotName: convSlot,
                sessionsService: (ctx as unknown as { sessions: unknown }).sessions,
                uiWorkspace: ctx.get('uiWorkspace'),
                slots,
                locale,
                openSettings,
              }),
            },
            WorkbenchPage as unknown as React.ComponentType<never>,
          ),
        )
        const dConv = slots.inject(convSlot, () =>
          slots.register(
            {
              name: convSlot,
            },
            WorkbenchConversationSlot as unknown as React.ComponentType<never>,
          ),
        )
        mainDisposers.set(wb.id, () => {
          dConv()
          dMain()
        })
      }

      // 3. Re-sync left sidebar entries when order/name/icon/id list changes
      const sidebarSig = workbenches.map((wb, idx) => `${wb.id}:${idx}:${wb.name}:${wb.icon}`).join('|')
      if (sidebarSig !== lastSidebarSig) {
        lastSidebarSig = sidebarSig
        disposeSidebar()
        sidebarDisposers = workbenches.map((wb, idx) => {
          const pId = panelIdFor(wb.id)
          const wbName = wb.name
          const wbIcon = wb.icon
          return slots.inject('sidebar.panellist', () =>
            slots.register(
              {
                name: 'sidebar.panellist',
                id: pId,
                order: 15 + idx,
                locale: LOCALE_NS,
                label: () => wbName || t('panel'),
              },
              (({ size }: { size: number }) =>
                React.createElement(WorkbenchIcon, { icon: wbIcon, size })) as React.ComponentType<never>,
            ),
          )
        })
      }
    }

    const applyEmbedSelection = (workbenches: readonly WorkbenchProfile[]) => {
      if (!embedState.embed) return
      const layout = ctx.get('layout') as LayoutServiceLike | undefined
      if (!layout) return
      // Keep DSH's own left sidebar collapsed in embed mode
      const snap = layout.getSnapshot?.()
      const li = snap?.layoutInfo
      if (li && layout.toggleSidebar) {
        const isNarrow = (li.viewportWidth ?? 1280) < 1024
        if ((isNarrow && li.narrowExpanded) || (!isNarrow && (li.sidebar ?? 280) !== 0)) {
          layout.toggleSidebar()
        }
      }
      if (workbenches.length === 0 || !layout.selectPanel) return
      const matched = desiredEmbedWorkbenchId
        ? workbenches.find((wb) => wb.id === desiredEmbedWorkbenchId)
        : workbenches[0]
      const targetWb = matched ?? workbenches[0]
      if (!targetWb) return
      const targetPanelId = panelIdFor(targetWb.id)
      if (snap?.panelInfo?.activePanelId !== targetPanelId) {
        layout.selectPanel(targetPanelId)
      }
    }

    syncWorkbenches(workbenchStore.getSnapshot().config.workbenches)
    applyEmbedSelection(workbenchStore.getSnapshot().config.workbenches)

    const unsubscribe = workbenchStore.subscribe(() => {
      const wbs = workbenchStore.getSnapshot().config.workbenches
      syncWorkbenches(wbs)
      applyEmbedSelection(wbs)
    })

    // In embed mode, also listen for layout store readiness & host postMessage switching
    let unsubLayout: (() => void) | undefined
    let embedRetryTimer: ReturnType<typeof setInterval> | undefined
    const onHostMessage = (event: MessageEvent) => {
      if (!embedState.embed || event.origin !== window.location.origin) return
      const data = event.data as { type?: string; workbenchId?: string } | null
      if (data?.type === 'dsh-workbench:select' && typeof data.workbenchId === 'string') {
        desiredEmbedWorkbenchId = data.workbenchId
        applyEmbedSelection(workbenchStore.getSnapshot().config.workbenches)
      }
    }
    if (embedState.embed && typeof window !== 'undefined') {
      window.addEventListener('message', onHostMessage)
      const attachLayout = () => {
        const layout = ctx.get('layout') as LayoutServiceLike | undefined
        if (!layout) return false
        applyEmbedSelection(workbenchStore.getSnapshot().config.workbenches)
        if (!unsubLayout && layout.subscribe) {
          unsubLayout = layout.subscribe(() => {
            applyEmbedSelection(workbenchStore.getSnapshot().config.workbenches)
          })
        }
        return true
      }
      if (!attachLayout()) {
        let attempts = 0
        embedRetryTimer = setInterval(() => {
          attempts += 1
          if (attachLayout() || attempts >= 40) {
            if (embedRetryTimer) clearInterval(embedRetryTimer)
          }
        }, 150)
      }
    }

    return () => {
      if (embedRetryTimer) clearInterval(embedRetryTimer)
      unsubLayout?.()
      if (embedState.embed && typeof window !== 'undefined') {
        window.removeEventListener('message', onHostMessage)
      }
      unsubscribe()
      disposeSidebar()
      for (const dispose of mainDisposers.values()) {
        try {
          dispose()
        } catch {
          // Ignore
        }
      }
      mainDisposers.clear()
    }
  }, 'dsh-workbench: dynamic panels')

  // System Settings tab icon & section
  ctx.effect(
    () =>
      slots.inject('settings.section.icon', () =>
        slots.register(
          {
            name: 'settings.section.icon',
            id: SETTINGS_SECTION_ID,
            order: 95,
            label: () => t('settingsNav'),
          },
          (({ size }: { size: number }) => React.createElement(IconWorkbench, { size })) as React.ComponentType<never>,
        ),
      ),
    'dsh-workbench: settings icon',
  )

  ctx.effect(
    () =>
      slots.inject('settings.section', () =>
        slots.register(
          {
            name: 'settings.section',
            id: SETTINGS_SECTION_ID,
            order: 95,
            label: () => t('settingsNav'),
            inject: () => ({ slots }),
          },
          WorkbenchSettingsSection as unknown as React.ComponentType<never>,
        ),
      ),
    'dsh-workbench: settings section',
  )
}
