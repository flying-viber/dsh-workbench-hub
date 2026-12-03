import { createReadStream } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import type {
  FileMetaResponse,
  PreviewKind,
  WorkspaceFsEntry,
  WorkspaceListResponse,
  WorkspaceScanResponse,
} from '../shared/types.js'

const MAX_LIST_ENTRIES = 2000
const MAX_SCAN_ENTRIES = 4000
const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_RAW_SERVE_BYTES = 50 * 1024 * 1024 // 50 MiB

const OFFICE_EXTS = new Set(['doc', 'docx', 'ppt', 'pptx'])
const EXCEL_EXTS = new Set(['xlsx', 'xls', 'csv', 'tsv'])
const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdx'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg'])
const HTML_EXTS = new Set(['html', 'htm'])
const CODE_EXTS = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs',
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml',
  'css', 'scss', 'sass', 'less',
  'py', 'pyi', 'go', 'rs', 'java', 'kt', 'kts', 'scala',
  'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh',
  'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1',
  'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'makefile',
  'vue', 'svelte', 'astro', 'lua', 'r', 'swift', 'dart', 'zig',
])
const TEXT_EXTS = new Set([
  'txt', 'log', 'ini', 'conf', 'cfg', 'rst', 'tex', 'diff', 'patch', 'properties', 'env',
])

export function isHiddenName(name: string): boolean {
  return name.startsWith('.')
}

export function normalizeRelPosix(input: string): string | null {
  if (typeof input !== 'string') return null
  const normalized = input.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (normalized === '') return ''
  const parts = normalized.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.includes('\0')) return null
    if (isHiddenName(part)) return null
  }
  return parts.join('/')
}

export async function resolveSafePath(
  workspaceRoot: string,
  relPosix: string,
): Promise<{ ok: true; absPath: string; realRoot: string; relPosix: string } | { ok: false; code: string; message: string }> {
  const norm = normalizeRelPosix(relPosix)
  if (norm === null) {
    return { ok: false, code: 'invalid-path', message: 'Invalid or hidden path' }
  }
  let realRoot: string
  try {
    realRoot = await realpath(workspaceRoot)
  } catch {
    return { ok: false, code: 'workspace-missing', message: 'Workspace directory does not exist' }
  }

  const candidate = norm === '' ? realRoot : resolve(realRoot, ...norm.split('/'))
  if (candidate !== realRoot && !candidate.startsWith(realRoot + sep)) {
    return { ok: false, code: 'path-escape', message: 'Path escapes workspace root' }
  }

  let realTarget: string
  try {
    realTarget = await realpath(candidate)
  } catch {
    return { ok: false, code: 'not-found', message: 'Path not found' }
  }

  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    return { ok: false, code: 'symlink-escape', message: 'Symlink escapes workspace root' }
  }

  // Verify no hidden segments in relative path
  const relOs = relative(realRoot, realTarget)
  if (relOs !== '') {
    const segs = relOs.split(sep)
    if (segs.some(s => isHiddenName(s))) {
      return { ok: false, code: 'hidden-path', message: 'Hidden files and directories are excluded' }
    }
  }

  return { ok: true, absPath: realTarget, realRoot, relPosix: norm }
}

export async function listWorkspaceDirectory(
  workspaceId: string,
  workspaceRoot: string,
  relDir: string,
): Promise<WorkspaceListResponse> {
  const resolved = await resolveSafePath(workspaceRoot, relDir)
  if (!resolved.ok) {
    throw Object.assign(new Error(resolved.message), { statusCode: resolved.code === 'not-found' ? 404 : 400 })
  }

  const st = await stat(resolved.absPath)
  if (!st.isDirectory()) {
    throw Object.assign(new Error('Target is not a directory'), { statusCode: 400 })
  }

  const dirents = await readdir(resolved.absPath, { withFileTypes: true })
  const entries: WorkspaceFsEntry[] = []
  let truncated = false

  for (const dirent of dirents) {
    if (isHiddenName(dirent.name)) continue

    let type: 'file' | 'directory' | null = null
    let size: number | undefined
    let mtimeMs: number | undefined
    const childAbs = join(resolved.absPath, dirent.name)

    try {
      const lst = await lstat(childAbs)
      const targetStat = lst.isSymbolicLink() ? await stat(childAbs) : lst
      if (lst.isSymbolicLink()) {
        const realChild = await realpath(childAbs)
        if (realChild !== resolved.realRoot && !realChild.startsWith(resolved.realRoot + sep)) {
          continue
        }
      }
      if (targetStat.isDirectory()) {
        type = 'directory'
        mtimeMs = targetStat.mtimeMs
      } else if (targetStat.isFile()) {
        type = 'file'
        size = targetStat.size
        mtimeMs = targetStat.mtimeMs
      }
    } catch {
      continue
    }

    if (!type) continue
    const childRel = resolved.relPosix ? `${resolved.relPosix}/${dirent.name}` : dirent.name
    entries.push({ name: dirent.name, path: childRel, type, size, mtimeMs })
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true
      break
    }
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })

  return {
    workspaceId,
    dir: resolved.relPosix,
    entries,
    truncated,
  }
}

export async function scanWorkspaceEntries(
  workspaceId: string,
  workspaceRoot: string,
): Promise<WorkspaceScanResponse> {
  let realRoot: string
  try {
    realRoot = await realpath(workspaceRoot)
    const st = await stat(realRoot)
    if (!st.isDirectory()) {
      return { workspaceId, files: [], folders: [], truncated: false }
    }
  } catch {
    return { workspaceId, files: [], folders: [], truncated: false }
  }

  const files: WorkspaceFsEntry[] = []
  const folders: WorkspaceFsEntry[] = []
  const queue: Array<{ abs: string; rel: string }> = [{ abs: realRoot, rel: '' }]
  let truncated = false
  let total = 0

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!
    let dirents
    try {
      dirents = await readdir(current.abs, { withFileTypes: true })
    } catch {
      continue
    }

    dirents.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))

    for (const dirent of dirents) {
      if (isHiddenName(dirent.name)) continue
      const childAbs = join(current.abs, dirent.name)
      const childRel = current.rel ? `${current.rel}/${dirent.name}` : dirent.name

      try {
        const lst = await lstat(childAbs)
        const targetStat = lst.isSymbolicLink() ? await stat(childAbs) : lst
        if (lst.isSymbolicLink()) {
          const realChild = await realpath(childAbs)
          if (realChild !== realRoot && !realChild.startsWith(realRoot + sep)) {
            continue
          }
        }
        if (targetStat.isDirectory()) {
          folders.push({
            name: dirent.name,
            path: childRel,
            type: 'directory',
            mtimeMs: targetStat.mtimeMs,
          })
          // Avoid blowing up scan budget on node_modules while still allowing it to be listed via folder picker
          if (dirent.name !== 'node_modules') {
            queue.push({ abs: childAbs, rel: childRel })
          }
          total++
        } else if (targetStat.isFile()) {
          files.push({
            name: dirent.name,
            path: childRel,
            type: 'file',
            size: targetStat.size,
            mtimeMs: targetStat.mtimeMs,
          })
          total++
        }
      } catch {
        continue
      }

      if (total >= MAX_SCAN_ENTRIES) {
        truncated = true
        break
      }
    }
  }

  return { workspaceId, files, folders, truncated }
}

export async function validateWorkspacePath(
  workspaceRoot: string,
  kind: 'file' | 'folder',
  relPosix: string,
): Promise<boolean> {
  const resolved = await resolveSafePath(workspaceRoot, relPosix)
  if (!resolved.ok) return false
  try {
    const st = await stat(resolved.absPath)
    return kind === 'folder' ? st.isDirectory() : st.isFile()
  } catch {
    return false
  }
}

export function extensionOf(filePath: string): string {
  const base = posix.basename(filePath).toLowerCase()
  if (base === 'dockerfile') return 'dockerfile'
  if (base === 'makefile') return 'makefile'
  const ext = extname(base)
  return ext.startsWith('.') ? ext.slice(1) : ext
}

export function classifyByExtension(filePath: string): PreviewKind | 'maybe-text' {
  const ext = extensionOf(filePath)
  if (OFFICE_EXTS.has(ext)) return 'office-pdf'
  if (ext === 'pdf') return 'pdf'
  if (EXCEL_EXTS.has(ext)) return 'excel'
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (ext === 'drawio') return 'drawio'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (HTML_EXTS.has(ext)) return 'html'
  if (CODE_EXTS.has(ext)) return 'code'
  if (TEXT_EXTS.has(ext)) return 'text'
  return 'maybe-text'
}

function isLikelyTextBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8192)
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return false
  }
  return true
}

export async function readFileMetaAndContent(
  workspaceId: string,
  workspaceRoot: string,
  relPath: string,
): Promise<FileMetaResponse> {
  const resolved = await resolveSafePath(workspaceRoot, relPath)
  if (!resolved.ok) {
    throw Object.assign(new Error(resolved.message), { statusCode: resolved.code === 'not-found' ? 404 : 400 })
  }

  const st = await stat(resolved.absPath)
  if (!st.isFile()) {
    throw Object.assign(new Error('Not a regular file'), { statusCode: 400 })
  }

  const name = posix.basename(resolved.relPosix)
  const ext = extensionOf(resolved.relPosix)
  let previewKind = classifyByExtension(resolved.relPosix)

  const needsText =
    previewKind === 'markdown' ||
    previewKind === 'code' ||
    previewKind === 'text' ||
    previewKind === 'drawio' ||
    previewKind === 'maybe-text'

  if (!needsText) {
    return {
      workspaceId,
      path: resolved.relPosix,
      name,
      ext,
      size: st.size,
      mtimeMs: st.mtimeMs,
      previewKind,
    }
  }

  const fh = await open(resolved.absPath, 'r')
  try {
    const readLen = Math.min(st.size, MAX_TEXT_READ_BYTES)
    const buf = Buffer.allocUnsafe(readLen)
    let offset = 0
    while (offset < readLen) {
      const { bytesRead } = await fh.read(buf, offset, readLen - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    const slice = offset === readLen ? buf : buf.subarray(0, offset)

    if (previewKind === 'maybe-text') {
      if (!isLikelyTextBuffer(slice)) {
        return {
          workspaceId,
          path: resolved.relPosix,
          name,
          ext,
          size: st.size,
          mtimeMs: st.mtimeMs,
          previewKind: 'unsupported',
        }
      }
      previewKind = 'text'
    }

    return {
      workspaceId,
      path: resolved.relPosix,
      name,
      ext,
      size: st.size,
      mtimeMs: st.mtimeMs,
      previewKind,
      text: slice.toString('utf8'),
      truncated: st.size > MAX_TEXT_READ_BYTES,
    }
  } finally {
    await fh.close()
  }
}

export async function readBoundedFileBytes(
  absPath: string,
  maxBytes: number,
  expectedVersion: string,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; version: string }> {
  signal.throwIfAborted()
  const st = await stat(absPath)
  if (!st.isFile()) {
    throw new Error('Not a regular file')
  }
  const actualVersion = `${st.mtimeMs}:${st.size}`
  if (actualVersion !== expectedVersion) {
    throw new Error('Source file changed')
  }
  if (st.size > maxBytes) {
    throw new Error(`File size (${st.size}) exceeds maxBytes (${maxBytes})`)
  }
  const fh = await open(absPath, 'r')
  try {
    const buf = Buffer.allocUnsafe(st.size)
    let offset = 0
    while (offset < st.size) {
      signal.throwIfAborted()
      const { bytesRead } = await fh.read(buf, offset, st.size - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, offset),
      version: actualVersion,
    }
  } finally {
    await fh.close()
  }
}

export function mimeTypeForExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'pdf': return 'application/pdf'
    case 'png': return 'image/png'
    case 'jpg':
    case 'jpeg': return 'image/jpeg'
    case 'gif': return 'image/gif'
    case 'webp': return 'image/webp'
    case 'bmp': return 'image/bmp'
    case 'ico': return 'image/x-icon'
    case 'avif': return 'image/avif'
    case 'svg': return 'image/svg+xml'
    case 'html':
    case 'htm': return 'text/html; charset=utf-8'
    case 'json': return 'application/json; charset=utf-8'
    case 'md':
    case 'markdown': return 'text/markdown; charset=utf-8'
    case 'csv': return 'text/csv; charset=utf-8'
    case 'tsv': return 'text/tab-separated-values; charset=utf-8'
    case 'txt': return 'text/plain; charset=utf-8'
    default: return 'application/octet-stream'
  }
}

export async function pipeRawFile(
  absPath: string,
  size: number,
  mimeType: string,
  downloadName: string | null,
  response: import('node:http').ServerResponse,
): Promise<void> {
  if (!downloadName && size > MAX_RAW_SERVE_BYTES) {
    response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ error: 'File too large for inline preview' }))
    return
  }
  const headers: Record<string, string | number> = {
    'cache-control': 'no-store',
    'content-type': mimeType,
    'content-length': size,
    'x-content-type-options': 'nosniff',
  }
  if (downloadName) {
    const encoded = encodeURIComponent(downloadName)
    headers['content-disposition'] = `attachment; filename*=UTF-8''${encoded}`
  }
  response.writeHead(200, headers)
  await new Promise<void>((resolvePipe, rejectPipe) => {
    const stream = createReadStream(absPath)
    stream.on('error', rejectPipe)
    response.on('close', () => {
      stream.destroy()
      resolvePipe()
    })
    stream.on('end', resolvePipe)
    stream.pipe(response)
  })
}

export function isAbsoluteLike(p: string): boolean {
  return isAbsolute(p)
}
