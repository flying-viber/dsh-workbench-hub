import React, { Component, useEffect, useMemo, useState, useSyncExternalStore } from 'react'

interface ObservableSource<T = unknown> {
  getSnapshot: () => T
  subscribe: (listener: () => void) => () => void
}

interface SlotEntryLike {
  options: {
    key?: string
    locale?: string
    store?: { create: () => ObservableSource & { actions: Record<string, (...args: unknown[]) => unknown> } }
    inject?: () => Record<string, unknown>
  }
  locale?: string
  store?: { create: () => ObservableSource & { actions: Record<string, (...args: unknown[]) => unknown> } }
  inject?: () => Record<string, unknown>
  component: React.ComponentType<Record<string, unknown>>
}

interface SlotsServiceLike {
  entriesOfSlot: (key: string) => readonly SlotEntryLike[]
  subscribe: (key: string, fn: () => void) => () => void
}

interface LocaleServiceLike {
  bind: (ns: string) => (key: string, params?: Record<string, unknown>) => string
  getSnapshot: () => { revision: number }
  subscribe: (fn: () => void) => () => void
}

function makeObservableHook<T>(source: ObservableSource<T>) {
  const subscribe = (listener: () => void) => source.subscribe(listener)
  const getSnapshot = () => source.getSnapshot()
  return function useBoundSnapshot<R = T>(selector?: (value: T) => R): R {
    const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    return selector ? selector(snap) : (snap as unknown as R)
  }
}

function capitalHookName(name: string): string {
  return 'use' + name.charAt(0).toUpperCase() + name.slice(1)
}

class ScheduleErrorBoundary extends Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="dsh-wb-empty">
          <p className="dsh-wb-empty-title">定时任务视图加载异常</p>
          <p className="dsh-wb-empty-desc">{this.state.error.message}</p>
        </div>
      )
    }
    return this.props.children
  }
}

export interface ScheduleHostViewProps {
  slots: SlotsServiceLike
  locale: LocaleServiceLike
  standardProps: Record<string, unknown>
  renderFactorySlot: unknown
}

function ScheduleEntryAdapter({
  entry,
  locale,
  standardProps,
  renderFactorySlot,
}: {
  entry: SlotEntryLike
  locale: LocaleServiceLike
  standardProps: Record<string, unknown>
  renderFactorySlot: unknown
}) {
  const subscribeLocale = useMemo(() => (fn: () => void) => locale.subscribe(fn), [locale])
  const getLocaleRev = useMemo(() => () => locale.getSnapshot().revision, [locale])
  const localeRev = useSyncExternalStore(subscribeLocale, getLocaleRev, getLocaleRev)

  const storeHandle = entry.store ?? entry.options.store
  const injectFn = entry.inject ?? entry.options.inject
  const localeNs = entry.locale ?? entry.options.locale

  const [storeInstance] = useState(() => (storeHandle ? storeHandle.create() : undefined))
  const useStore = useMemo(() => (storeInstance ? makeObservableHook(storeInstance) : undefined), [storeInstance])

  const injectedProps = useMemo(() => {
    const raw = injectFn ? injectFn() : {}
    const { hooks, ...rest } = raw as { hooks?: Record<string, ObservableSource> } & Record<string, unknown>
    const out: Record<string, unknown> = { ...rest }
    if (hooks) {
      for (const [k, src] of Object.entries(hooks)) {
        if (src) out[capitalHookName(k)] = makeObservableHook(src)
      }
    }
    return out
  }, [injectFn])

  const t = useMemo(() => {
    if (!localeNs) return undefined
    return locale.bind(localeNs)
  }, [locale, localeNs, localeRev])

  const Comp = entry.component

  return (
    <Comp
      {...standardProps}
      {...injectedProps}
      {...(useStore && storeInstance ? { useStore, actions: storeInstance.actions } : {})}
      {...(t ? { t } : {})}
      renderFactorySlot={renderFactorySlot}
    />
  )
}

export function ScheduleHostView(props: ScheduleHostViewProps) {
  const [version, setVersion] = useState(0)

  useEffect(() => {
    return props.slots.subscribe('main', () => setVersion((v) => v + 1))
  }, [props.slots])

  const scheduleEntry = useMemo(() => {
    void version
    return props.slots
      .entriesOfSlot('main')
      .find((e) => e.options.key === 'schedules' || e.options.key === 'schedule')
  }, [props.slots, version])

  if (!scheduleEntry) {
    return (
      <div className="dsh-wb-empty" data-testid="wb-schedule-unavailable">
        <p className="dsh-wb-empty-title">定时任务模块未启用</p>
        <p className="dsh-wb-empty-desc">
          当前 dsh-web 环境未加载 <code>ui-schedule</code> 插件，无法展示定时任务视图。
        </p>
      </div>
    )
  }

  return (
    <ScheduleErrorBoundary>
      <div className="dsh-wb-conv-body" data-testid="wb-schedule-view" style={{ height: '100%' }}>
        <ScheduleEntryAdapter
          entry={scheduleEntry}
          locale={props.locale}
          standardProps={props.standardProps}
          renderFactorySlot={props.renderFactorySlot}
        />
      </div>
    </ScheduleErrorBoundary>
  )
}
