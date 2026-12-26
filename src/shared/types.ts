export type WorkbenchNodeKind = 'session' | 'file' | 'folder'

export type WorkbenchIconId =
  | 'workbench'
  | 'database'
  | 'video'
  | 'code'
  | 'chart'
  | 'folder'
  | 'sparkles'
  | 'book'
  | 'rocket'
  | 'briefcase'
  | 'shield'
  | 'globe'

export const WORKBENCH_ICON_IDS: readonly WorkbenchIconId[] = [
  'workbench',
  'database',
  'video',
  'code',
  'chart',
  'folder',
  'sparkles',
  'book',
  'rocket',
  'briefcase',
  'shield',
  'globe',
] as const

export interface WorkbenchItemConfig {
  id: string
  kind: WorkbenchNodeKind
  /** sessionId for 'session', relative POSIX path within workspace for 'file' | 'folder' */
  target: string
  cachedName?: string
}

export interface WorkbenchWorkspaceConfig {
  workspaceId: string
  cachedTitle?: string
  cachedPath?: string
  items: WorkbenchItemConfig[]
}

export interface WorkbenchProfile {
  id: string
  name: string
  icon: WorkbenchIconId
  showSchedule: boolean
  workspaces: WorkbenchWorkspaceConfig[]
}

export interface WorkbenchTodoEntry {
  workspaceId: string
  /** Normalized relative POSIX path within workspace */
  path: string
  count: number
  note?: string
  updatedAt: number
  updatedBy?: 'llm' | 'user'
}

/** Map keyed by `${workspaceId}::${normalizedRelPosixPath}` */
export type WorkbenchTodoMap = Record<string, WorkbenchTodoEntry>

export interface WorkbenchConfigV1 {
  version: 1
  showSchedule: boolean
  workspaces: WorkbenchWorkspaceConfig[]
}

export type WorkbenchOfficeEngine = 'builtin' | 'fast-office'

export interface WorkbenchConfig {
  version: 2
  workbenches: WorkbenchProfile[]
  todos: WorkbenchTodoMap
  officeEngine: WorkbenchOfficeEngine
}

export const DEFAULT_WORKBENCH_ID = 'workbench-default'

export const DEFAULT_WORKBENCH_CONFIG: WorkbenchConfig = {
  version: 2,
  workbenches: [
    {
      id: DEFAULT_WORKBENCH_ID,
      name: '工作台',
      icon: 'workbench',
      showSchedule: false,
      workspaces: [],
    },
  ],
  todos: {},
  officeEngine: 'builtin',
}

export function makeTodoKey(workspaceId: string, relPosixPath: string): string {
  return `${workspaceId}::${relPosixPath}`
}

export function stripFileExtension(filename: string): string {
  const lastSlash = filename.lastIndexOf('/')
  const dir = lastSlash >= 0 ? filename.slice(0, lastSlash + 1) : ''
  const base = lastSlash >= 0 ? filename.slice(lastSlash + 1) : filename
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === base.length - 1) return filename
  return dir + base.slice(0, dotIdx)
}

export interface FolderTodoStats {
  totalCount: number
  ownCount: number
  childrenCount: number
  ownNote?: string
  childrenDetails: Array<{ path: string; count: number; note?: string }>
}

export function computeFolderTodoStats(
  todos: WorkbenchTodoMap | undefined,
  workspaceId: string,
  folderRelPosix: string,
): FolderTodoStats {
  if (!todos) {
    return { totalCount: 0, ownCount: 0, childrenCount: 0, childrenDetails: [] }
  }
  const ownEntry = todos[makeTodoKey(workspaceId, folderRelPosix)]
  const ownCount = ownEntry && ownEntry.count > 0 ? ownEntry.count : 0
  const prefix = folderRelPosix ? `${folderRelPosix}/` : ''

  let childrenCount = 0
  const childrenDetails: Array<{ path: string; count: number; note?: string }> = []

  for (const entry of Object.values(todos)) {
    if (entry.workspaceId !== workspaceId || entry.count <= 0) continue
    if (prefix) {
      if (!entry.path.startsWith(prefix)) continue
    } else if (!entry.path) {
      continue
    }
    childrenCount += entry.count
    childrenDetails.push({ path: entry.path, count: entry.count, note: entry.note })
  }

  childrenDetails.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))

  return {
    totalCount: ownCount + childrenCount,
    ownCount,
    childrenCount,
    ownNote: ownEntry?.note,
    childrenDetails,
  }
}

export interface HostWorkspaceInfo {
  id: string
  title: string
  path: string
  status: 'ok' | 'missing-dir'
  sessionIds: string[]
}

export interface WorkspaceFsEntry {
  name: string
  /** Relative POSIX path from workspace root */
  path: string
  type: 'file' | 'directory'
  size?: number
  mtimeMs?: number
}

export interface WorkspaceListResponse {
  workspaceId: string
  dir: string
  entries: WorkspaceFsEntry[]
  truncated: boolean
}

export interface WorkspaceScanResponse {
  workspaceId: string
  files: WorkspaceFsEntry[]
  folders: WorkspaceFsEntry[]
  truncated: boolean
}

export interface WorkbenchValidationRequest {
  workspaces: Array<{
    workspaceId: string
    paths: Array<{ kind: 'file' | 'folder'; target: string }>
  }>
}

export interface WorkbenchValidationResponse {
  /** workspaceId -> 'ok' | 'missing' | 'missing-dir' */
  workspaces: Record<string, 'ok' | 'missing' | 'missing-dir'>
  /** workspaceId -> { [target]: boolean } */
  paths: Record<string, Record<string, boolean>>
}

export type PreviewKind =
  | 'office-pdf'
  | 'pdf'
  | 'excel'
  | 'markdown'
  | 'drawio'
  | 'image'
  | 'html'
  | 'code'
  | 'text'
  | 'unsupported'

export interface FileMetaResponse {
  workspaceId: string
  path: string
  name: string
  ext: string
  size: number
  mtimeMs: number
  previewKind: PreviewKind
  /** UTF-8 text content for markdown/code/text/drawio/csv/tsv when under limit */
  text?: string
  truncated?: boolean
  /** Error code if unable to preview */
  error?: string
}
