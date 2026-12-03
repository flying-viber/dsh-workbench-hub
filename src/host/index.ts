import type { IncomingMessage, ServerResponse } from 'node:http'
import { stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, posix } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { OfficeSourceKey, type OfficeExtension } from '@deepseek-ai/dsh-office-kit'
import type { z as zType } from 'zod'
import {
  DEFAULT_WORKBENCH_CONFIG,
  type HostWorkspaceInfo,
  type WorkbenchConfig,
  type WorkbenchValidationRequest,
  type WorkbenchValidationResponse,
} from '../shared/types.js'
import {
  extensionOf,
  listWorkspaceDirectory,
  mimeTypeForExtension,
  normalizeRelPosix,
  pipeRawFile,
  readBoundedFileBytes,
  readFileMetaAndContent,
  resolveSafePath,
  scanWorkspaceEntries,
  validateWorkspacePath,
} from './workspace-fs.js'
import { parseOfficeFallback } from './office-fallback.js'

const require = createRequire(import.meta.url)
const z = (() => {
  try {
    return require('zod').z as typeof zType
  } catch {
    const storageDomainPkg = require.resolve('@deepseek-ai/dsh-storage-domain/package.json')
    const zodPath = require.resolve('zod', { paths: [dirname(storageDomainPkg)] })
    return require(zodPath).z as typeof zType
  }
})()

const ROUTE_PREFIX = '/dsh-workbench/api'
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024

const workbenchItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['session', 'file', 'folder']),
  target: z.string().min(1),
  cachedName: z.string().optional(),
})

const workbenchWorkspaceSchema = z.object({
  workspaceId: z.string().min(1),
  cachedTitle: z.string().optional(),
  cachedPath: z.string().optional(),
  items: z.array(workbenchItemSchema),
})

const workbenchConfigSchema = z.object({
  version: z.literal(1),
  showSchedule: z.boolean(),
  workspaces: z.array(workbenchWorkspaceSchema),
})

const workbenchDomainSpec = defineDomain({
  name: 'dsh_workbench',
  version: 1,
  global: {
    schema: workbenchConfigSchema,
    initial: DEFAULT_WORKBENCH_CONFIG,
  },
  tables: {},
})

export const name = 'dsh-workbench-hub'
export const inject = ['webServer', 'workspaceRegistry', 'storageDomain']

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  if (response.headersSent) return
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(payload))
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_JSON_BODY_BYTES) {
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 })
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 })
  }
}

function sanitizeConfig(input: WorkbenchConfig): WorkbenchConfig {
  const seenWorkspaces = new Set<string>()
  const workspaces = []
  for (const ws of input.workspaces) {
    if (seenWorkspaces.has(ws.workspaceId)) continue
    seenWorkspaces.add(ws.workspaceId)
    const seenItems = new Set<string>()
    const items = []
    for (const item of ws.items) {
      let target = item.target
      if (item.kind === 'file' || item.kind === 'folder') {
        const norm = normalizeRelPosix(target)
        if (!norm) continue
        target = norm
      }
      const dedupeKey = `${item.kind}:${target}`
      if (seenItems.has(dedupeKey)) continue
      seenItems.add(dedupeKey)
      items.push({
        id: item.id,
        kind: item.kind,
        target,
        ...(item.cachedName ? { cachedName: item.cachedName } : {}),
      })
    }
    workspaces.push({
      workspaceId: ws.workspaceId,
      ...(ws.cachedTitle ? { cachedTitle: ws.cachedTitle } : {}),
      ...(ws.cachedPath ? { cachedPath: ws.cachedPath } : {}),
      items,
    })
  }
  return {
    version: 1,
    showSchedule: Boolean(input.showSchedule),
    workspaces,
  }
}

export function apply(ctx: Context): void {
  // Suppress auto-generated settings form in "Plugin Config" tab; we provide our own Settings section.
  ctx.inject(['settings'], (scoped) => {
    const settingsService = scoped.get('settings') as { configure?: (opts: { auto?: boolean }) => () => void } | undefined
    if (typeof settingsService?.configure === 'function') {
      try {
        scoped.effect(() => settingsService.configure!({ auto: false }), 'dsh-workbench: settings policy')
      } catch {
        // Ignore if settings policy already registered
      }
    }
  })

  const domainPromise = ctx.storageDomain.open(workbenchDomainSpec)
  ctx.effect(() => () => {
    void domainPromise.then((domain) => domain.close()).catch(() => {})
  }, 'dsh-workbench: storage domain lifetime')

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      // Enforce Host connection auth / origin gate
      const connection = ctx.get('connection') as {
        requestRejection?: (req: IncomingMessage) => number | undefined
      } | undefined
      const gate = connection?.requestRejection
      if (typeof gate === 'function') {
        let status: number | undefined
        try {
          status = gate.call(connection, request)
        } catch {
          status = 403
        }
        if (status !== undefined) {
          sendJson(response, status, { error: 'refused' })
          return
        }
      }

      const url = new URL(request.url ?? '/', 'http://local')
      const subpath = url.pathname.slice(ROUTE_PREFIX.length) || '/'
      const method = (request.method ?? 'GET').toUpperCase()

      if (subpath === '/config') {
        const domain = await domainPromise
        if (method === 'GET') {
          sendJson(response, 200, domain.global.get())
          return
        }
        if (method === 'PUT' || method === 'POST') {
          const body = await readJsonBody(request)
          const parsed = workbenchConfigSchema.safeParse(body)
          if (!parsed.success) {
            sendJson(response, 400, { error: 'Invalid workbench config', issues: parsed.error.issues })
            return
          }
          const sanitized = sanitizeConfig(parsed.data)
          await domain.global.set(sanitized)
          sendJson(response, 200, sanitized)
          return
        }
        sendJson(response, 405, { error: 'Method not allowed' })
        return
      }

      if (subpath === '/workspaces' && method === 'GET') {
        const registry = ctx.workspaceRegistry
        const all = registry.list()
        const result: HostWorkspaceInfo[] = await Promise.all(
          all.map(async (ws) => ({
            id: ws.id,
            title: ws.title,
            path: ws.path,
            status: await ws.status(),
            sessionIds: [...ws.sessionIds],
          })),
        )
        sendJson(response, 200, { workspaces: result })
        return
      }

      if (subpath === '/scan' && method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? ''
        const ws = ctx.workspaceRegistry.get(workspaceId as never)
        if (!ws) {
          sendJson(response, 404, { error: 'Workspace not found' })
          return
        }
        const scanned = await scanWorkspaceEntries(ws.id, ws.path)
        sendJson(response, 200, scanned)
        return
      }

      if (subpath === '/list' && method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? ''
        const dir = url.searchParams.get('dir') ?? ''
        const ws = ctx.workspaceRegistry.get(workspaceId as never)
        if (!ws) {
          sendJson(response, 404, { error: 'Workspace not found' })
          return
        }
        const listing = await listWorkspaceDirectory(ws.id, ws.path, dir)
        sendJson(response, 200, listing)
        return
      }

      if (subpath === '/validate' && method === 'POST') {
        const body = (await readJsonBody(request)) as WorkbenchValidationRequest
        const out: WorkbenchValidationResponse = { workspaces: {}, paths: {} }
        if (Array.isArray(body?.workspaces)) {
          await Promise.all(
            body.workspaces.map(async (entry) => {
              const ws = ctx.workspaceRegistry.get(entry.workspaceId as never)
              if (!ws) {
                out.workspaces[entry.workspaceId] = 'missing'
                out.paths[entry.workspaceId] = {}
                return
              }
              const st = await ws.status()
              out.workspaces[entry.workspaceId] = st
              const pathMap: Record<string, boolean> = {}
              if (st === 'ok' && Array.isArray(entry.paths)) {
                await Promise.all(
                  entry.paths.map(async (p) => {
                    pathMap[p.target] = await validateWorkspacePath(ws.path, p.kind, p.target)
                  }),
                )
              }
              out.paths[entry.workspaceId] = pathMap
            }),
          )
        }
        sendJson(response, 200, out)
        return
      }

      if (subpath === '/file-meta' && method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? ''
        const filePath = url.searchParams.get('path') ?? ''
        const ws = ctx.workspaceRegistry.get(workspaceId as never)
        if (!ws) {
          sendJson(response, 404, { error: 'Workspace not found' })
          return
        }
        const meta = await readFileMetaAndContent(ws.id, ws.path, filePath)
        sendJson(response, 200, meta)
        return
      }

      if (subpath === '/file-raw' && method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? ''
        const filePath = url.searchParams.get('path') ?? ''
        const download = url.searchParams.get('download') === '1'
        const ws = ctx.workspaceRegistry.get(workspaceId as never)
        if (!ws) {
          sendJson(response, 404, { error: 'Workspace not found' })
          return
        }
        const resolved = await resolveSafePath(ws.path, filePath)
        if (!resolved.ok) {
          sendJson(response, resolved.code === 'not-found' ? 404 : 400, { error: resolved.message, code: resolved.code })
          return
        }
        const st = await stat(resolved.absPath)
        if (!st.isFile()) {
          sendJson(response, 400, { error: 'Not a regular file' })
          return
        }
        const name = posix.basename(resolved.relPosix)
        const ext = extensionOf(resolved.relPosix)
        const mime = download ? 'application/octet-stream' : mimeTypeForExtension(ext)
        await pipeRawFile(resolved.absPath, st.size, mime, download ? name : null, response)
        return
      }

      if (subpath === '/file-office-pdf' && method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? ''
        const filePath = url.searchParams.get('path') ?? ''
        const ws = ctx.workspaceRegistry.get(workspaceId as never)
        if (!ws) {
          sendJson(response, 404, { error: 'Workspace not found' })
          return
        }
        const officeKit = ctx.get('officeKit')
        if (!officeKit) {
          sendJson(response, 503, { error: 'Office rendering service (officeKit) is unavailable' })
          return
        }
        const resolved = await resolveSafePath(ws.path, filePath)
        if (!resolved.ok) {
          sendJson(response, resolved.code === 'not-found' ? 404 : 400, { error: resolved.message, code: resolved.code })
          return
        }
        const st = await stat(resolved.absPath)
        if (!st.isFile()) {
          sendJson(response, 400, { error: 'Not a regular file' })
          return
        }
        const ext = extensionOf(resolved.relPosix)
        if (ext !== 'doc' && ext !== 'docx' && ext !== 'ppt' && ext !== 'pptx') {
          sendJson(response, 400, { error: 'Unsupported office extension' })
          return
        }
        const abortController = new AbortController()
        request.on('close', () => abortController.abort())

        const version = `${st.mtimeMs}:${st.size}`
        const result = await officeKit.convert(
          {
            extension: ext as OfficeExtension,
            priority: 'foreground',
            source: {
              key: OfficeSourceKey(`workbench:${ws.id}:${resolved.relPosix}`),
              version,
              bytes: st.size,
              read: async (signal, maxBytes) =>
                readBoundedFileBytes(resolved.absPath, maxBytes, version, signal),
            },
          },
          abortController.signal,
        )

        if (response.headersSent) return
        response.writeHead(200, {
          'cache-control': 'no-store',
          'content-type': 'application/pdf',
          'content-length': result.pdf.byteLength,
          'x-content-type-options': 'nosniff',
        })
        response.end(Buffer.from(result.pdf))
        return
      }

      if (subpath === '/file-office-fallback' && method === 'GET') {
        const workspaceId = url.searchParams.get('workspaceId') ?? ''
        const filePath = url.searchParams.get('path') ?? ''
        const ws = ctx.workspaceRegistry.get(workspaceId as never)
        if (!ws) {
          sendJson(response, 404, { error: 'Workspace not found' })
          return
        }
        const resolved = await resolveSafePath(ws.path, filePath)
        if (!resolved.ok) {
          sendJson(response, resolved.code === 'not-found' ? 404 : 400, { error: resolved.message, code: resolved.code })
          return
        }
        const ext = extensionOf(resolved.relPosix)
        if (ext !== 'docx' && ext !== 'pptx') {
          sendJson(response, 400, { error: 'Fallback parser only supports .docx and .pptx' })
          return
        }
        const parsed = await parseOfficeFallback(resolved.absPath, ext)
        sendJson(response, 200, parsed)
        return
      }

      sendJson(response, 404, { error: 'Not found' })
    } catch (error) {
      const statusCode =
        typeof (error as { statusCode?: unknown })?.statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500
      const message = error instanceof Error ? error.message : String(error)
      sendJson(response, statusCode, { error: message })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler }),
    'dsh-workbench: http routes',
  )
}
