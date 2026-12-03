export type WorkbenchNodeKind = 'session' | 'file' | 'folder'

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

export interface WorkbenchConfig {
  version: 1
  showSchedule: boolean
  workspaces: WorkbenchWorkspaceConfig[]
}

export const DEFAULT_WORKBENCH_CONFIG: WorkbenchConfig = {
  version: 1,
  showSchedule: false,
  workspaces: [],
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
