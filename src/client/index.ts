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
import { workbenchStore } from './api.js'
import { IconWorkbench } from './icons.js'
import { WorkbenchSettingsSection } from './settings/WorkbenchSettingsSection.js'
import { WorkbenchConversationSlot } from './workbench/ConversationHostView.js'
import { WorkbenchPage } from './workbench/WorkbenchPage.js'
import cssText from './styles.css'

const PLUGIN_ID = 'dsh-workbench-hub'
const PANEL_ID = 'workbench'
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

export const inject = ['slots', 'locale', 'sessions']

export function apply(ctx: Context): void {
  injectStyles()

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

  // Preload workbench config early
  void workbenchStore.ensureLoaded()

  const slots = (ctx as unknown as {
    slots: {
      inject: (key: string, cb: () => () => void) => () => void
      register: (options: Record<string, unknown>, comp: React.ComponentType<never>) => () => void
      entriesOfSlot: (key: string) => readonly never[]
      subscribe: (key: string, fn: () => void) => () => void
    }
  }).slots

  // 1. Left navigation bar entry
  ctx.effect(
    () =>
      slots.inject('sidebar.panellist', () =>
        slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 15,
            locale: LOCALE_NS,
            label: () => t('panel'),
          },
          (({ size }: { size: number }) => React.createElement(IconWorkbench, { size })) as React.ComponentType<never>,
        ),
      ),
    'dsh-workbench: sidebar panellist',
  )

  // 2. Main panel: Workbench (declares private child slot `workbench.conversation` so ui-renderer provides SessionProvider)
  ctx.effect(
    () =>
      slots.inject('main', () =>
        slots.register(
          {
            name: 'main',
            key: PANEL_ID,
            children: {
              'workbench.conversation': {
                kind: 'single',
                scope: 'session-maybe',
              },
            },
            inject: () => ({
              sessionsService: (ctx as unknown as { sessions: unknown }).sessions,
              uiWorkspace: ctx.get('uiWorkspace'),
              slots,
              locale,
              openSettings: () => {
                const trigger = document.querySelector<HTMLElement>(
                  'button[aria-haspopup="dialog"][aria-label*="设置"], button[aria-haspopup="dialog"][aria-label*="Settings"]',
                )
                trigger?.click()
              },
            }),
          },
          WorkbenchPage as unknown as React.ComponentType<never>,
        ),
      ),
    'dsh-workbench: main panel',
  )

  // 3. Private session-scoped conversation host inside Workbench
  ctx.effect(
    () =>
      slots.inject('workbench.conversation', () =>
        slots.register(
          {
            name: 'workbench.conversation',
          },
          WorkbenchConversationSlot as unknown as React.ComponentType<never>,
        ),
      ),
    'dsh-workbench: conversation host',
  )

  // 4. System Settings tab icon & section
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
          },
          WorkbenchSettingsSection as unknown as React.ComponentType<never>,
        ),
      ),
    'dsh-workbench: settings section',
  )
}
