import {
  DEFAULT_WORKBENCH_CONFIG,
  makeTodoKey,
  type FileMetaResponse,
  type HostWorkspaceInfo,
  type WorkbenchConfig,
  type WorkbenchOfficeEngine,
  type WorkbenchProfile,
  type WorkbenchTodoMap,
  type WorkbenchValidationRequest,
  type WorkbenchValidationResponse,
  type WorkspaceListResponse,
  type WorkspaceScanResponse,
} from '../shared/types.js'

export function getDshProxyPrefix(): string {
  if (typeof window === 'undefined') return ''
  const explicit = (window as unknown as { __DSH_PROXY_PREFIX__?: string }).__DSH_PROXY_PREFIX__
  if (typeof explicit === 'string' && explicit.startsWith('/')) {
    return explicit.replace(/\/+$/, '')
  }
  const pathname = window.location.pathname || ''
  if (pathname === '/dsh-proxy' || pathname.startsWith('/dsh-proxy/')) {
    return '/dsh-proxy'
  }
  return ''
}

export function withDshProxyPrefix(path: string): string {
  const prefix = getDshProxyPrefix()
  if (!prefix || !path.startsWith('/') || path.startsWith(`${prefix}/`)) return path
  return `${prefix}${path}`
}

const API_BASE = withDshProxyPrefix('/dsh-workbench/api')

export interface WorkbenchStoreSnapshot {
  config: WorkbenchConfig
  loaded: boolean
  loading: boolean
  saving: boolean
  error: string | null
}

class WorkbenchConfigStore {
  private snapshot: WorkbenchStoreSnapshot = {
    config: DEFAULT_WORKBENCH_CONFIG,
    loaded: false,
    loading: false,
    saving: false,
    error: null,
  }
  private listeners = new Set<() => void>()
  private inflightLoad: Promise<WorkbenchConfig> | null = null
  private eventSource: EventSource | null = null

  getSnapshot = (): WorkbenchStoreSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(patch: Partial<WorkbenchStoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // Ignore subscriber error
      }
    }
  }

  connectEvents(): () => void {
    if (typeof EventSource === 'undefined') return () => {}
    if (!this.eventSource) {
      const es = new EventSource(`${API_BASE}/events`)
      es.addEventListener('update', () => {
        void this.ensureLoaded(true)
      })
      this.eventSource = es
    }
    return () => {
      if (this.eventSource) {
        this.eventSource.close()
        this.eventSource = null
      }
    }
  }

  async ensureLoaded(force = false): Promise<WorkbenchConfig> {
    if (this.snapshot.loaded && !force) return this.snapshot.config
    if (this.inflightLoad && !force) return this.inflightLoad

    this.emit({ loading: true, error: null })
    let promise: Promise<WorkbenchConfig> | null = null
    promise = (async () => {
      try {
        const res = await fetch(`${API_BASE}/config`, { credentials: 'same-origin' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const data = (await res.json()) as WorkbenchConfig
        this.emit({ config: data, loaded: true, loading: false, error: null })
        return data
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.emit({ loading: false, error: msg })
        return this.snapshot.config
      } finally {
        if (this.inflightLoad === promise) this.inflightLoad = null
      }
    })()

    this.inflightLoad = promise
    return promise
  }

  async saveWorkbenches(workbenches: WorkbenchProfile[]): Promise<WorkbenchConfig> {
    const prev = this.snapshot.config
    const optimistic: WorkbenchConfig = {
      version: 2,
      workbenches,
      todos: prev.todos,
      officeEngine: prev.officeEngine ?? 'builtin',
    }
    this.emit({ config: optimistic, saving: true, error: null })
    try {
      // Omit `todos` in body so host preserves any concurrent LLM todo updates
      const res = await fetch(`${API_BASE}/config`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: 2,
          workbenches,
          officeEngine: prev.officeEngine ?? 'builtin',
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`)
      }
      const saved = (await res.json()) as WorkbenchConfig
      this.emit({ config: saved, loaded: true, saving: false, error: null })
      return saved
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.emit({ config: prev, saving: false, error: msg })
      throw err
    }
  }

  async saveOfficeEngine(officeEngine: WorkbenchOfficeEngine): Promise<WorkbenchConfig> {
    const prev = this.snapshot.config
    const optimistic: WorkbenchConfig = {
      ...prev,
      officeEngine,
    }
    this.emit({ config: optimistic, saving: true, error: null })
    try {
      const res = await fetch(`${API_BASE}/config`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: 2,
          workbenches: prev.workbenches,
          officeEngine,
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`)
      }
      const saved = (await res.json()) as WorkbenchConfig
      this.emit({ config: saved, loaded: true, saving: false, error: null })
      return saved
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.emit({ config: prev, saving: false, error: msg })
      throw err
    }
  }

  async setTodo(input: {
    workspaceId: string
    path: string
    count: number
    note?: string
  }): Promise<WorkbenchTodoMap> {
    const prev = this.snapshot.config
    const key = makeTodoKey(input.workspaceId, input.path)
    const nextCount = Math.max(0, Math.floor(input.count))
    const optimisticTodos: WorkbenchTodoMap = { ...prev.todos }
    if (nextCount <= 0) {
      delete optimisticTodos[key]
    } else {
      optimisticTodos[key] = {
        workspaceId: input.workspaceId,
        path: input.path,
        count: nextCount,
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        updatedAt: Date.now(),
        updatedBy: 'user',
      }
    }
    this.emit({ config: { ...prev, todos: optimisticTodos }, saving: true, error: null })
    try {
      const res = await fetch(`${API_BASE}/todos`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceId: input.workspaceId,
          path: input.path,
          count: nextCount,
          note: input.note,
          updatedBy: 'user',
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`)
      }
      const body = (await res.json()) as { todos: WorkbenchTodoMap }
      const latest = this.snapshot.config
      this.emit({
        config: { ...latest, todos: body.todos },
        loaded: true,
        saving: false,
        error: null,
      })
      return body.todos
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.emit({ config: prev, saving: false, error: msg })
      throw err
    }
  }
}

export const workbenchStore = new WorkbenchConfigStore()

export async function fetchHostWorkspaces(): Promise<HostWorkspaceInfo[]> {
  const res = await fetch(`${API_BASE}/workspaces`, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = (await res.json()) as { workspaces: HostWorkspaceInfo[] }
  return data.workspaces
}

export async function scanWorkspaceFs(workspaceId: string): Promise<WorkspaceScanResponse> {
  const res = await fetch(`${API_BASE}/scan?workspaceId=${encodeURIComponent(workspaceId)}`, {
    credentials: 'same-origin',
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as WorkspaceScanResponse
}

export async function listWorkspaceDir(workspaceId: string, dir: string): Promise<WorkspaceListResponse> {
  const res = await fetch(
    `${API_BASE}/list?workspaceId=${encodeURIComponent(workspaceId)}&dir=${encodeURIComponent(dir)}`,
    { credentials: 'same-origin' },
  )
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as WorkspaceListResponse
}

export async function validateWorkbenchPaths(
  payload: WorkbenchValidationRequest,
): Promise<WorkbenchValidationResponse> {
  const res = await fetch(`${API_BASE}/validate`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as WorkbenchValidationResponse
}

export async function fetchFileMeta(
  workspaceId: string,
  filePath: string,
  signal?: AbortSignal,
): Promise<FileMetaResponse> {
  const res = await fetch(
    `${API_BASE}/file-meta?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(filePath)}`,
    { credentials: 'same-origin', signal },
  )
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error((body as { error?: string }).error || `HTTP ${res.status}`)
  }
  return (await res.json()) as FileMetaResponse
}

export function fileRawUrl(workspaceId: string, filePath: string, download = false): string {
  return `${API_BASE}/file-raw?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(filePath)}${download ? '&download=1' : ''}`
}

export function fileOfficePdfUrl(workspaceId: string, filePath: string): string {
  return `${API_BASE}/file-office-pdf?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(filePath)}`
}

export function fileOfficeFallbackUrl(workspaceId: string, filePath: string): string {
  return `${API_BASE}/file-office-fallback?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(filePath)}`
}
