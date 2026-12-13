import type { IncomingMessage, ServerResponse } from 'node:http'
import { stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { OfficeSourceKey, type OfficeExtension } from '@deepseek-ai/dsh-office-kit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { z as zType } from 'zod'
import {
  DEFAULT_WORKBENCH_CONFIG,
  DEFAULT_WORKBENCH_ID,
  makeTodoKey,
  WORKBENCH_ICON_IDS,
  type HostWorkspaceInfo,
  type WorkbenchConfig,
  type WorkbenchConfigV1,
  type WorkbenchIconId,
  type WorkbenchOfficeEngine,
  type WorkbenchProfile,
  type WorkbenchTodoEntry,
  type WorkbenchTodoMap,
  type WorkbenchValidationRequest,
  type WorkbenchValidationResponse,
  type WorkbenchWorkspaceConfig,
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
const ICON_ID_SET = new Set<string>(WORKBENCH_ICON_IDS)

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

const workbenchProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  icon: z.string().optional(),
  showSchedule: z.boolean(),
  workspaces: z.array(workbenchWorkspaceSchema),
})

const workbenchTodoEntrySchema = z.object({
  workspaceId: z.string().min(1),
  path: z.string().min(1),
  count: z.number().int().min(0),
  note: z.string().optional(),
  updatedAt: z.number(),
  updatedBy: z.enum(['llm', 'user']).optional(),
})

const workbenchConfigV1Schema = z.object({
  version: z.literal(1),
  showSchedule: z.boolean(),
  workspaces: z.array(workbenchWorkspaceSchema),
})

const workbenchConfigV2Schema = z.object({
  version: z.literal(2),
  workbenches: z.array(workbenchProfileSchema),
  todos: z.record(z.string(), workbenchTodoEntrySchema).optional(),
  officeEngine: z.enum(['builtin', 'fast-office']).optional(),
})

const workbenchStorageSchema = z.union([workbenchConfigV2Schema, workbenchConfigV1Schema])

const workbenchDomainSpec = defineDomain({
  name: 'dsh_workbench',
  version: 2,
  compatibleVersions: [1],
  global: {
    schema: workbenchStorageSchema,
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

function sanitizeWorkspaces(input: readonly WorkbenchWorkspaceConfig[]): WorkbenchWorkspaceConfig[] {
  const seenWorkspaces = new Set<string>()
  const workspaces: WorkbenchWorkspaceConfig[] = []
  for (const ws of input) {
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
  return workspaces
}

function sanitizeIcon(icon: string | undefined): WorkbenchIconId {
  if (icon && ICON_ID_SET.has(icon)) return icon as WorkbenchIconId
  return 'workbench'
}

function sanitizeTodos(input: Record<string, WorkbenchTodoEntry> | undefined): WorkbenchTodoMap {
  const out: WorkbenchTodoMap = {}
  if (!input || typeof input !== 'object') return out
  for (const entry of Object.values(input)) {
    if (!entry || typeof entry !== 'object') continue
    const workspaceId = String(entry.workspaceId ?? '').trim()
    const normPath = normalizeRelPosix(entry.path)
    const count = Math.floor(Number(entry.count))
    if (!workspaceId || !normPath || !Number.isFinite(count) || count <= 0) continue
    const key = makeTodoKey(workspaceId, normPath)
    const note = typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim().slice(0, 500) : undefined
    out[key] = {
      workspaceId,
      path: normPath,
      count,
      ...(note ? { note } : {}),
      updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
      ...(entry.updatedBy === 'llm' || entry.updatedBy === 'user' ? { updatedBy: entry.updatedBy } : {}),
    }
  }
  return out
}

function sanitizeOfficeEngine(
  engine: string | undefined,
  fallback?: WorkbenchOfficeEngine,
): WorkbenchOfficeEngine {
  if (engine === 'fast-office' || engine === 'builtin') return engine
  return fallback === 'fast-office' ? 'fast-office' : 'builtin'
}

function normalizeStoredConfig(
  raw:
    | WorkbenchConfig
    | WorkbenchConfigV1
    | {
        version: 2
        workbenches: Array<Omit<WorkbenchProfile, 'icon'> & { icon?: string }>
        todos?: WorkbenchTodoMap
        officeEngine?: string
      },
  fallbackTodos?: WorkbenchTodoMap,
  fallbackOfficeEngine?: WorkbenchOfficeEngine,
): WorkbenchConfig {
  if (raw.version === 1) {
    return {
      version: 2,
      workbenches: [
        {
          id: DEFAULT_WORKBENCH_ID,
          name: '工作台',
          icon: 'workbench',
          showSchedule: Boolean(raw.showSchedule),
          workspaces: sanitizeWorkspaces(raw.workspaces),
        },
      ],
      todos: sanitizeTodos(fallbackTodos),
      officeEngine: sanitizeOfficeEngine(undefined, fallbackOfficeEngine),
    }
  }

  const seenIds = new Set<string>()
  const workbenches: WorkbenchProfile[] = []
  for (const wb of raw.workbenches) {
    const id = wb.id.trim()
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    const trimmedName = wb.name.trim() || '未命名工作台'
    workbenches.push({
      id,
      name: trimmedName.slice(0, 40),
      icon: sanitizeIcon(wb.icon),
      showSchedule: Boolean(wb.showSchedule),
      workspaces: sanitizeWorkspaces(wb.workspaces),
    })
  }

  return {
    version: 2,
    workbenches,
    todos: sanitizeTodos(raw.todos !== undefined ? raw.todos : fallbackTodos),
    officeEngine: sanitizeOfficeEngine(raw.officeEngine, fallbackOfficeEngine),
  }
}

interface WorkspaceLike {
  id: string
  title: string
  path: string
  status: () => Promise<'ok' | 'missing-dir'>
  sessionIds: readonly string[]
}

function normalizePathForCompare(p: string): string {
  const resolved = resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function resolveTodoTarget(
  workspaces: readonly WorkspaceLike[],
  input: { filePath?: string; workspaceId?: string; path?: string },
): { ok: true; workspaceId: string; path: string } | { ok: false; error: string } {
  const rawFilePath = typeof input.filePath === 'string' ? input.filePath.trim() : ''
  const rawWorkspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
  const rawRelPath = typeof input.path === 'string' ? input.path.trim() : ''

  if (rawWorkspaceId && rawRelPath) {
    const ws = workspaces.find((w) => w.id === rawWorkspaceId)
    if (!ws) {
      return { ok: false, error: `Workspace not found: ${rawWorkspaceId}` }
    }
    const norm = normalizeRelPosix(rawRelPath)
    if (!norm) {
      return { ok: false, error: `Invalid or hidden relative path: ${rawRelPath}` }
    }
    return { ok: true, workspaceId: ws.id, path: norm }
  }

  if (rawFilePath) {
    if (!isAbsolute(rawFilePath)) {
      if (rawWorkspaceId) {
        const ws = workspaces.find((w) => w.id === rawWorkspaceId)
        if (!ws) return { ok: false, error: `Workspace not found: ${rawWorkspaceId}` }
        const norm = normalizeRelPosix(rawFilePath)
        if (!norm) return { ok: false, error: `Invalid or hidden relative path: ${rawFilePath}` }
        return { ok: true, workspaceId: ws.id, path: norm }
      }
      return { ok: false, error: 'filePath must be an absolute path (or provide workspaceId + path)' }
    }

    const targetNorm = normalizePathForCompare(rawFilePath)
    let bestMatch: { ws: WorkspaceLike; rootLen: number; relPosix: string } | null = null

    for (const ws of workspaces) {
      if (!ws.path) continue
      const wsRootNorm = normalizePathForCompare(ws.path)
      const rootPrefix = wsRootNorm.endsWith(sep) ? wsRootNorm : wsRootNorm + sep
      if (targetNorm.startsWith(rootPrefix)) {
        const relOs = relative(resolve(ws.path), resolve(rawFilePath))
        const relPosix = normalizeRelPosix(relOs)
        if (relPosix && (!bestMatch || wsRootNorm.length > bestMatch.rootLen)) {
          bestMatch = { ws, rootLen: wsRootNorm.length, relPosix }
        }
      }
    }

    if (!bestMatch) {
      return {
        ok: false,
        error: `No registered workspace contains path: ${rawFilePath}. Please provide workspaceId and relative path.`,
      }
    }
    return { ok: true, workspaceId: bestMatch.ws.id, path: bestMatch.relPosix }
  }

  return { ok: false, error: 'Provide either absolute filePath, or both workspaceId and path' }
}

interface TodoMutationInput {
  filePath?: string
  workspaceId?: string
  path?: string
  count: number
  note?: string
  updatedBy?: 'llm' | 'user'
}

function tryLoadDefineTool(): ((def: Record<string, unknown>) => unknown) | null {
  try {
    const mod = require('@deepseek-ai/dsh-tools') as { defineTool?: (def: Record<string, unknown>) => unknown }
    if (typeof mod?.defineTool === 'function') return mod.defineTool
  } catch {
    // Fallback below
  }
  try {
    const storageDomainPkg = require.resolve('@deepseek-ai/dsh-storage-domain/package.json')
    const toolsPath = require.resolve('@deepseek-ai/dsh-tools', { paths: [dirname(storageDomainPkg)] })
    const mod = require(toolsPath) as { defineTool?: (def: Record<string, unknown>) => unknown }
    if (typeof mod?.defineTool === 'function') return mod.defineTool
  } catch {
    // Not resolvable
  }
  return null
}

export function apply(ctx: Context): void {
  // Suppress auto-generated settings form in "Plugin Config" tab; we provide our own Settings section.
  ctx.inject(['settings'], (scoped: Context) => {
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
    void domainPromise.then((domain: { close: () => Promise<void> }) => domain.close()).catch(() => {})
  }, 'dsh-workbench: storage domain lifetime')

  // Serialize read-modify-write mutations to prevent races between Settings UI and LLM tool calls
  let writeChain: Promise<unknown> = Promise.resolve()
  function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = writeChain.then(fn, fn)
    writeChain = next.then(() => undefined, () => undefined)
    return next
  }

  // SSE subscribers for real-time UI updates when LLM or API mutates todos/config
  const sseClients = new Set<ServerResponse>()
  const broadcastUpdate = (type: 'config' | 'todos'): void => {
    const payload = `event: update\ndata: ${JSON.stringify({ type, ts: Date.now() })}\n\n`
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res)
        continue
      }
      try {
        res.write(payload)
      } catch {
        sseClients.delete(res)
      }
    }
  }

  const keepaliveTimer = setInterval(() => {
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res)
        continue
      }
      try {
        res.write(': ping\n\n')
      } catch {
        sseClients.delete(res)
      }
    }
  }, 25_000)

  ctx.effect(() => () => {
    clearInterval(keepaliveTimer)
    for (const res of [...sseClients]) {
      try {
        res.end()
      } catch {
        // Ignore
      }
    }
    sseClients.clear()
  }, 'dsh-workbench: sse lifetime')

  const readCurrentConfig = async (): Promise<WorkbenchConfig> => {
    const domain = await domainPromise
    return normalizeStoredConfig(domain.global.get() as WorkbenchConfig | WorkbenchConfigV1)
  }

  const applyTodoMutations = async (
    mutations: readonly TodoMutationInput[],
    defaultUpdatedBy: 'llm' | 'user',
  ): Promise<{ updated: Array<{ workspaceId: string; path: string; count: number; note?: string; cleared: boolean }>; todos: WorkbenchTodoMap }> => {
    const allWorkspaces = ctx.workspaceRegistry.list() as readonly WorkspaceLike[]
    const resolvedItems: Array<{ workspaceId: string; path: string; count: number; note?: string; updatedBy: 'llm' | 'user' }> = []

    for (const m of mutations) {
      const target = resolveTodoTarget(allWorkspaces, m)
      if (!target.ok) {
        throw Object.assign(new Error(target.error), { statusCode: 400 })
      }
      const rawCount = Number(m.count)
      if (!Number.isFinite(rawCount) || rawCount < 0) {
        throw Object.assign(new Error('count must be a non-negative integer'), { statusCode: 400 })
      }
      const count = Math.floor(rawCount)
      const note = typeof m.note === 'string' && m.note.trim() ? m.note.trim().slice(0, 500) : undefined
      resolvedItems.push({
        workspaceId: target.workspaceId,
        path: target.path,
        count,
        note,
        updatedBy: m.updatedBy ?? defaultUpdatedBy,
      })
    }

    return runExclusive(async () => {
      const domain = await domainPromise
      const current = normalizeStoredConfig(domain.global.get() as WorkbenchConfig | WorkbenchConfigV1)
      const nextTodos: WorkbenchTodoMap = { ...current.todos }
      const updated: Array<{ workspaceId: string; path: string; count: number; note?: string; cleared: boolean }> = []

      for (const item of resolvedItems) {
        const key = makeTodoKey(item.workspaceId, item.path)
        if (item.count <= 0) {
          delete nextTodos[key]
          updated.push({ workspaceId: item.workspaceId, path: item.path, count: 0, cleared: true })
        } else {
          nextTodos[key] = {
            workspaceId: item.workspaceId,
            path: item.path,
            count: item.count,
            ...(item.note ? { note: item.note } : {}),
            updatedAt: Date.now(),
            updatedBy: item.updatedBy,
          }
          updated.push({
            workspaceId: item.workspaceId,
            path: item.path,
            count: item.count,
            ...(item.note ? { note: item.note } : {}),
            cleared: false,
          })
        }
      }

      const nextConfig: WorkbenchConfig = {
        ...current,
        todos: nextTodos,
      }
      await domain.global.set(nextConfig)
      broadcastUpdate('todos')
      return { updated, todos: nextTodos }
    })
  }

  // Register native DeepSeek Harness LLM tools (auto-exposed to models in conversations)
  ctx.inject(['tools'], (scoped: Context) => {
    const toolsService = scoped.get('tools') as { register?: (tool: unknown) => () => void } | undefined
    if (typeof toolsService?.register !== 'function' || typeof defineTool !== 'function') return

    const setTodoTool = defineTool({
      name: 'workbench_set_todo',
      description:
        'Set or clear the pending todo item count (and optional brief note) for a file or folder displayed in the user Workbench directory tree. ' +
        'Use this after analyzing tasks (e.g., an Excel sheet or checklist) to highlight remaining unfinished items. ' +
        'Pass count = 0 to clear the todo badge. Accepts either an absolute filePath (automatically matched to its workspace) or workspaceId + relative path.',
      parameters: {
        filePath: {
          type: 'string',
          description: 'Absolute path to the file or folder on disk (automatically matched against registered workspaces).',
        },
        workspaceId: {
          type: 'string',
          description: 'Workspace ID (optional when filePath is an absolute path inside a workspace).',
        },
        path: {
          type: 'string',
          description: 'Relative POSIX path within the workspace (used together with workspaceId).',
        },
        count: {
          type: 'number',
          required: true,
          description: 'Number of pending todo items (non-negative integer; pass 0 to clear).',
        },
        note: {
          type: 'string',
          description: 'Optional concise summary shown when hovering the badge (e.g., "共10项任务，已完成5项，剩余5项待处理").',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
        },
        render: (_args: unknown, value: { workspaceId: string; path: string; count: number; note?: string; cleared: boolean }) => [
          {
            type: 'text',
            text: value.cleared
              ? `Cleared workbench todo badge for ${value.path} (workspace: ${value.workspaceId}).`
              : `Set workbench todo count for ${value.path} (workspace: ${value.workspaceId}) to ${value.count}${value.note ? ` (${value.note})` : ''}.`,
          },
        ],
      },
      async execute(args: { filePath?: string; workspaceId?: string; path?: string; count: number; note?: string }) {
        const res = await applyTodoMutations(
          [
            {
              filePath: args.filePath,
              workspaceId: args.workspaceId,
              path: args.path,
              count: args.count,
              note: args.note,
              updatedBy: 'llm',
            },
          ],
          'llm',
        )
        return res.updated[0]
      },
    })

    const getTodosTool = defineTool({
      name: 'workbench_get_todos',
      description:
        'List pending todo counts currently set on files and folders in the Workbench. Optionally filter by workspaceId or absolute filePath.',
      parameters: {
        workspaceId: {
          type: 'string',
          description: 'Optional workspace ID to filter todos.',
        },
        filePath: {
          type: 'string',
          description: 'Optional absolute path of a specific file or folder to inspect.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
        },
        render: (_args: unknown, value: { totalItems: number; totalCount: number; items: WorkbenchTodoEntry[] }) => [
          {
            type: 'text',
            text:
              value.items.length === 0
                ? 'No pending workbench todos found.'
                : `Found ${value.totalItems} item(s) with ${value.totalCount} total pending todo(s):\n` +
                  value.items
                    .map((i) => `- [${i.workspaceId}] ${i.path}: ${i.count}${i.note ? ` (${i.note})` : ''}`)
                    .join('\n'),
          },
        ],
      },
      async execute(args: { workspaceId?: string; filePath?: string }) {
        const cfg = await readCurrentConfig()
        let items = Object.values(cfg.todos)

        if (args.filePath) {
          const allWorkspaces = ctx.workspaceRegistry.list() as readonly WorkspaceLike[]
          const resolved = resolveTodoTarget(allWorkspaces, { filePath: args.filePath, workspaceId: args.workspaceId })
          if (resolved.ok) {
            items = items.filter(
              (i) =>
                i.workspaceId === resolved.workspaceId &&
                (i.path === resolved.path || i.path.startsWith(`${resolved.path}/`)),
            )
          } else {
            items = []
          }
        } else if (args.workspaceId) {
          items = items.filter((i) => i.workspaceId === args.workspaceId)
        }

        items.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
        const totalCount = items.reduce((acc, i) => acc + i.count, 0)
        return {
          totalItems: items.length,
          totalCount,
          items,
        }
      },
    })

    scoped.effect(() => toolsService.register!(setTodoTool), 'dsh-workbench: tool workbench_set_todo')
    scoped.effect(() => toolsService.register!(getTodosTool), 'dsh-workbench: tool workbench_get_todos')
    console.log('[dsh-workbench] Registered 2 LLM tools: workbench_set_todo, workbench_get_todos')
  })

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

      if (subpath === '/events' && method === 'GET') {
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        response.write(': connected\n\n')
        sseClients.add(response)
        request.on('close', () => {
          sseClients.delete(response)
        })
        return
      }

      if (subpath === '/config') {
        if (method === 'GET') {
          const cfg = await readCurrentConfig()
          sendJson(response, 200, cfg)
          return
        }
        if (method === 'PUT' || method === 'POST') {
          const body = await readJsonBody(request)
          const parsed = workbenchStorageSchema.safeParse(body)
          if (!parsed.success) {
            sendJson(response, 400, { error: 'Invalid workbench config', issues: parsed.error.issues })
            return
          }
          const saved = await runExclusive(async () => {
            const domain = await domainPromise
            const current = normalizeStoredConfig(domain.global.get() as WorkbenchConfig | WorkbenchConfigV1)
            // Preserve existing todos and officeEngine if caller did not explicitly include them
            const sanitized = normalizeStoredConfig(parsed.data as never, current.todos, current.officeEngine)
            await domain.global.set(sanitized)
            broadcastUpdate('config')
            return sanitized
          })
          sendJson(response, 200, saved)
          return
        }
        sendJson(response, 405, { error: 'Method not allowed' })
        return
      }

      if (subpath === '/todos') {
        if (method === 'GET') {
          const cfg = await readCurrentConfig()
          const workspaceId = url.searchParams.get('workspaceId')?.trim() || ''
          const relPath = url.searchParams.get('path')?.trim() || ''
          let items = Object.values(cfg.todos)
          if (workspaceId) items = items.filter((i) => i.workspaceId === workspaceId)
          if (relPath) {
            const norm = normalizeRelPosix(relPath)
            if (norm) {
              items = items.filter((i) => i.path === norm || i.path.startsWith(`${norm}/`))
            }
          }
          const filteredMap: WorkbenchTodoMap = {}
          for (const item of items) {
            filteredMap[makeTodoKey(item.workspaceId, item.path)] = item
          }
          sendJson(response, 200, { todos: filteredMap, items })
          return
        }
        if (method === 'PUT' || method === 'POST') {
          const body = (await readJsonBody(request)) as
            | { items?: TodoMutationInput[] }
            | TodoMutationInput
          const list: TodoMutationInput[] = Array.isArray((body as { items?: unknown }).items)
            ? ((body as { items: TodoMutationInput[] }).items)
            : [body as TodoMutationInput]
          if (list.length === 0) {
            sendJson(response, 400, { error: 'No todo items provided' })
            return
          }
          const result = await applyTodoMutations(list, 'llm')
          sendJson(response, 200, { ok: true, ...result })
          return
        }
        if (method === 'DELETE') {
          const qsWs = url.searchParams.get('workspaceId') ?? undefined
          const qsPath = url.searchParams.get('path') ?? undefined
          const qsFilePath = url.searchParams.get('filePath') ?? undefined
          const body = (qsWs || qsPath || qsFilePath ? {} : await readJsonBody(request)) as {
            workspaceId?: string
            path?: string
            filePath?: string
          }
          const result = await applyTodoMutations(
            [
              {
                workspaceId: qsWs ?? body.workspaceId,
                path: qsPath ?? body.path,
                filePath: qsFilePath ?? body.filePath,
                count: 0,
              },
            ],
            'user',
          )
          sendJson(response, 200, { ok: true, ...result })
          return
        }
        sendJson(response, 405, { error: 'Method not allowed' })
        return
      }

      if (subpath === '/workspaces' && method === 'GET') {
        const registry = ctx.workspaceRegistry
        const all = registry.list() as readonly WorkspaceLike[]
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
              read: async (signal: AbortSignal, maxBytes: number) =>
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
