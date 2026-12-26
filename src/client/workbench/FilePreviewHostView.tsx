import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Marked } from 'marked'
import hljs from 'highlight.js'
import * as XLSX from 'xlsx'
import { stripFileExtension, type FileMetaResponse, type WorkbenchOfficeEngine } from '../../shared/types.js'
import { fetchFileMeta, fileOfficeFallbackUrl, fileOfficePdfUrl, fileRawUrl, withDshProxyPrefix } from '../api.js'
import { FileIcon } from '../icons.js'

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
})

function sanitizeHtml(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(["'])\s*javascript:[^"']*\1/gi, 'href="#"')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  const ds = document.documentElement.dataset
  if (ds.theme === 'dark' || ds.colorScheme === 'dark') return true
  if (document.documentElement.classList.contains('dark')) return true
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
}

type OfficeFallbackPayload =
  | {
      kind: 'docx'
      blocks: Array<
        | { type: 'heading'; level: number; text: string }
        | { type: 'paragraph'; text: string }
        | { type: 'table'; rows: string[][] }
      >
    }
  | {
      kind: 'pptx'
      slides: Array<{ index: number; title: string; lines: string[] }>
    }

function OfficePdfViewer({
  workspaceId,
  path,
  name,
  ext,
  reloadKey,
}: {
  workspaceId: string
  path: string
  name: string
  ext: string
  reloadKey: number
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [fallbackData, setFallbackData] = useState<OfficeFallbackPayload | null>(null)
  const [fallbackReason, setFallbackReason] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | null = null
    setLoading(true)
    setError(null)
    setBlobUrl(null)
    setFallbackData(null)
    setFallbackReason(null)

    fetch(`${fileOfficePdfUrl(workspaceId, path)}&_r=${reloadKey}`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (res.ok) {
          const blob = await res.blob()
          if (controller.signal.aborted) return
          objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
          setBlobUrl(objectUrl)
          setLoading(false)
          return
        }
        const body = await res.json().catch(() => ({}))
        const reason = (body as { error?: string }).error || `转换失败 (HTTP ${res.status})`
        if (ext === 'docx' || ext === 'pptx') {
          const fbRes = await fetch(`${fileOfficeFallbackUrl(workspaceId, path)}&_r=${reloadKey}`, {
            credentials: 'same-origin',
            signal: controller.signal,
          })
          if (fbRes.ok) {
            const fbJson = (await fbRes.json()) as OfficeFallbackPayload
            if (controller.signal.aborted) return
            setFallbackData(fbJson)
            setFallbackReason(reason)
            setLoading(false)
            return
          }
        }
        throw new Error(reason)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })

    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [workspaceId, path, ext, reloadKey])

  if (loading) {
    return (
      <div className="dsh-wb-empty" data-testid="wb-preview-loading">
        <p className="dsh-wb-empty-title">正在渲染文档...</p>
        <p className="dsh-wb-empty-desc">正在通过 OfficeKit 引擎转换「{stripFileExtension(name)}」，请稍候。</p>
      </div>
    )
  }

  if (blobUrl) {
    return <iframe className="dsh-wb-iframe" src={blobUrl} title={name} data-testid="wb-office-pdf-frame" />
  }

  if (fallbackData) {
    return (
      <div className="dsh-wb-office-fallback" data-testid="wb-office-fallback">
        <div className="dsh-wb-warn-box" style={{ marginBottom: 16 }}>
          提示：宿主 OfficeKit 引擎暂不可用（{fallbackReason}），已自动切换为内置 OOXML 文档结构预览；点击右上角「下载」可获取完整原文件。
        </div>
        {fallbackData.kind === 'docx' ? (
          <div className="dsh-wb-markdown" style={{ padding: 0 }}>
            {fallbackData.blocks.length === 0 ? (
              <p style={{ color: 'var(--dsw-alias-label-secondary, #57606a)' }}>文档内容为空</p>
            ) : (
              fallbackData.blocks.map((block, idx) => {
                if (block.type === 'heading') {
                  const Tag = (`h${Math.min(6, Math.max(1, block.level))}`) as keyof JSX.IntrinsicElements
                  return <Tag key={idx}>{block.text}</Tag>
                }
                if (block.type === 'table') {
                  return (
                    <table key={idx}>
                      <tbody>
                        {block.rows.map((r, rIdx) => (
                          <tr key={rIdx}>
                            {r.map((cell, cIdx) => (
                              <td key={cIdx}>{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                }
                return <p key={idx}>{block.text}</p>
              })
            )}
          </div>
        ) : (
          <div className="dsh-wb-slides">
            {fallbackData.slides.length === 0 ? (
              <p style={{ color: 'var(--dsw-alias-label-secondary, #57606a)' }}>演示文稿无幻灯片内容</p>
            ) : (
              fallbackData.slides.map((slide) => (
                <div key={slide.index} className="dsh-wb-slide-card">
                  <div className="dsh-wb-slide-badge">第 {slide.index} 页</div>
                  <h3 className="dsh-wb-slide-title">{slide.title}</h3>
                  {slide.lines.length > 0 && (
                    <ul className="dsh-wb-slide-lines">
                      {slide.lines.map((line, lIdx) => (
                        <li key={lIdx}>{line}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="dsh-wb-empty" data-testid="wb-preview-error">
      <p className="dsh-wb-empty-title">文档渲染失败</p>
      <p className="dsh-wb-empty-desc">{error || '无法生成预览视图'}</p>
      <a className="dsh-wb-btn dsh-wb-btn-primary" href={fileRawUrl(workspaceId, path, true)} download={name}>
        下载原文件
      </a>
    </div>
  )
}

function ExcelViewer({ workspaceId, path, ext, reloadKey }: { workspaceId: string; path: string; ext: string; reloadKey: number }) {
  const [sheets, setSheets] = useState<Array<{ name: string; rows: string[][] }>>([])
  const [activeSheet, setActiveSheet] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setActiveSheet(0)

    fetch(`${fileRawUrl(workspaceId, path)}&_r=${reloadKey}`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = await res.arrayBuffer()
        if (controller.signal.aborted) return
        let wb: XLSX.WorkBook
        if (ext === 'csv' || ext === 'tsv') {
          const text = new TextDecoder('utf-8').decode(buf)
          wb = XLSX.read(text, { type: 'string', FS: ext === 'tsv' ? '\t' : ',' })
        } else {
          wb = XLSX.read(new Uint8Array(buf), { type: 'array' })
        }
        const parsed = wb.SheetNames.map((sheetName) => {
          const ws = wb.Sheets[sheetName]
          const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' })
          const rows = aoa.slice(0, 2000).map((row) =>
            (Array.isArray(row) ? row : []).map((cell) => (cell === null || cell === undefined ? '' : String(cell))),
          )
          return { name: sheetName, rows }
        })
        setSheets(parsed)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })

    return () => controller.abort()
  }, [workspaceId, path, ext, reloadKey])

  if (loading) {
    return (
      <div className="dsh-wb-empty">
        <p className="dsh-wb-empty-desc">正在解析表格...</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="dsh-wb-empty">
        <p className="dsh-wb-empty-title">表格解析失败</p>
        <p className="dsh-wb-empty-desc">{error}</p>
      </div>
    )
  }

  const current = sheets[activeSheet]
  const maxCols = current ? Math.max(1, ...current.rows.map((r) => r.length)) : 1
  const headerRow = current?.rows[0] ?? []
  const bodyRows = current?.rows.slice(1) ?? []

  return (
    <div className="dsh-wb-excel-wrap" data-testid="wb-excel-view">
      {sheets.length > 1 && (
        <div className="dsh-wb-excel-tabs">
          {sheets.map((s, idx) => (
            <button
              key={s.name}
              type="button"
              className="dsh-wb-excel-tab"
              data-active={idx === activeSheet}
              onClick={() => setActiveSheet(idx)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="dsh-wb-excel-table-wrap">
        {!current || current.rows.length === 0 ? (
          <div className="dsh-wb-empty">
            <p className="dsh-wb-empty-desc">当前工作表为空</p>
          </div>
        ) : (
          <table className="dsh-wb-excel-table">
            <thead>
              <tr>
                <th className="dsh-wb-excel-row-num">#</th>
                {Array.from({ length: maxCols }).map((_, cIdx) => (
                  <th key={cIdx}>{headerRow[cIdx] ?? `Col ${cIdx + 1}`}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  <td className="dsh-wb-excel-row-num">{rIdx + 2}</td>
                  {Array.from({ length: maxCols }).map((_, cIdx) => (
                    <td key={cIdx} title={row[cIdx] ?? ''}>
                      {row[cIdx] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function DrawioViewer({ xml, name }: { xml: string; name: string }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [runtimeUrl, setRuntimeUrl] = useState<string | null>(null)
  const [runtimeAvailable, setRuntimeAvailable] = useState<'checking' | 'ready' | 'missing'>('checking')
  const [dark] = useState(() => isDarkTheme())

  useEffect(() => {
    let cancelled = false
    const candidates = [
      withDshProxyPrefix('/dsh-fast-office/drawio/index.html'),
      withDshProxyPrefix('/dsh-drawio/runtime/index.html'),
    ]
    ;(async () => {
      for (const candidate of candidates) {
        try {
          const res = await fetch(candidate, { method: 'HEAD', credentials: 'same-origin' })
          if (res.ok) {
            if (!cancelled) {
              setRuntimeUrl(candidate)
              setRuntimeAvailable('ready')
            }
            return
          }
        } catch {
          // try next runtime candidate
        }
      }
      if (!cancelled) {
        setRuntimeUrl(null)
        setRuntimeAvailable('missing')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const post = useCallback((msg: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage(JSON.stringify(msg), window.location.origin)
  }, [])

  useEffect(() => {
    if (runtimeAvailable !== 'ready') return
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== window.location.origin) return
      let msg: { event?: string }
      try {
        msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
      } catch {
        return
      }
      if (msg?.event === 'configure') {
        post({
          action: 'configure',
          config: {
            compressXml: false,
            enableCssDarkMode: true,
            defaultLibraries: 'general;uml;er;bpmn;flowchart;basic;arrows2',
            enabledLibraries: null,
          },
        })
      } else if (msg?.event === 'init') {
        post({
          action: 'load',
          xml,
          autosave: 0,
          title: name,
          dark,
          noExitBtn: 1,
          saveAndExit: 0,
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [runtimeAvailable, xml, name, dark, post])

  if (runtimeAvailable === 'checking') {
    return (
      <div className="dsh-wb-empty">
        <p className="dsh-wb-empty-desc">正在初始化 Draw.io 画布...</p>
      </div>
    )
  }

  if (runtimeAvailable === 'missing' || !runtimeUrl) {
    return (
      <div className="dsh-wb-empty">
        <p className="dsh-wb-empty-title">未检测到 Draw.io 运行时</p>
        <p className="dsh-wb-empty-desc">当前环境未挂载 <code>dsh-fast-office</code> 或 <code>@civilization/dsh-drawio</code> 离线运行时，以下展示原始 XML。</p>
        <pre style={{ maxWidth: '90%', maxHeight: 300, overflow: 'auto', textAlign: 'left', padding: 12, borderRadius: 8, background: 'rgba(128,128,128,0.1)' }}>
          {xml}
        </pre>
      </div>
    )
  }

  const src = `${runtimeUrl}?embed=1&proto=json&spin=1&offline=1&local=1&sync=manual&math=0&plugins=0&splash=0&chrome=0&nav=1&noSaveBtn=1&noExitBtn=1&saveAndExit=0&dark=${dark ? '1' : '0'}`
  return <iframe ref={frameRef} className="dsh-wb-iframe" src={src} title={name} data-testid="wb-drawio-frame" />
}

function MarkdownViewer({ text }: { text: string }) {
  const [rawMode, setRawMode] = useState(false)
  const html = useMemo(() => {
    const rendered = markedInstance.parse(text) as string
    return sanitizeHtml(rendered)
  }, [text])

  if (rawMode) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div style={{ padding: '6px 16px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.15))', display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="dsh-wb-btn dsh-wb-btn-sm" onClick={() => setRawMode(false)}>
            渲染视图
          </button>
        </div>
        <div style={{ flex: 1, overflow: 'auto' }}>
          <CodeViewer text={text} ext="markdown" />
        </div>
      </div>
    )
  }

  return (
    <div style={{ position: 'relative' }} data-testid="wb-markdown-view">
      <div style={{ position: 'sticky', top: 8, float: 'right', marginRight: 16, zIndex: 2 }}>
        <button type="button" className="dsh-wb-btn dsh-wb-btn-sm" onClick={() => setRawMode(true)}>
          源码
        </button>
      </div>
      <div className="dsh-wb-markdown" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  )
}

function CodeViewer({ text, ext }: { text: string; ext: string }) {
  const highlightedLines = useMemo(() => {
    const rawLines = text.split('\n')
    // Avoid expensive highlight on huge files (> 3000 lines)
    if (rawLines.length > 3000) {
      return rawLines.map((line) => ({ html: null as string | null, raw: line }))
    }
    try {
      const result = ext && hljs.getLanguage(ext)
        ? hljs.highlight(text, { language: ext })
        : hljs.highlightAuto(text.slice(0, 20000))
      return result.value.split('\n').map((htmlLine) => ({ html: htmlLine, raw: '' }))
    } catch {
      return rawLines.map((line) => ({ html: null as string | null, raw: line }))
    }
  }, [text, ext])

  return (
    <div className="dsh-wb-code-wrap" data-testid="wb-code-view">
      {highlightedLines.map((line, idx) => (
        <div key={idx} className="dsh-wb-code-line">
          <span className="dsh-wb-code-ln">{idx + 1}</span>
          {line.html !== null ? (
            <span className="dsh-wb-code-text" dangerouslySetInnerHTML={{ __html: line.html || ' ' }} />
          ) : (
            <span className="dsh-wb-code-text">{line.raw || ' '}</span>
          )}
        </div>
      ))}
    </div>
  )
}

const FAST_OFFICE_SLOT_NAME = 'sidebar.right.tab.document'
const FAST_OFFICE_SLOT_KEY = 'dsh-fast-office:document'
const FAST_OFFICE_EXTS = new Set([
  'docx',
  'doc',
  'odt',
  'rtf',
  'xlsx',
  'xls',
  'ods',
  'csv',
  'pptx',
  'ppt',
  'odp',
  'md',
  'markdown',
  'drawio',
  'dio',
  'pdf',
])

interface DocumentSlotEntryLike {
  options?: { key?: string }
  key?: string
  component: React.ComponentType<Record<string, unknown>>
}

interface SlotsServiceLike {
  entriesOfSlot: (key: string) => readonly DocumentSlotEntryLike[]
  subscribe: (key: string, fn: () => void) => () => void
}

function buildSessionResourceAddress(sessionId: string, relPosixPath: string): string {
  const encodedSegments = relPosixPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${encodedSegments}`
}

class FastOfficeErrorBoundary extends Component<
  { children: React.ReactNode; onFallback?: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="dsh-wb-empty" data-testid="wb-fast-office-error">
          <p className="dsh-wb-empty-title">dsh-fast-office 视图渲染异常</p>
          <p className="dsh-wb-empty-desc">{this.state.error.message}</p>
          {this.props.onFallback && (
            <button type="button" className="dsh-wb-btn dsh-wb-btn-sm" onClick={this.props.onFallback}>
              临时切换为内置只读预览
            </button>
          )}
        </div>
      )
    }
    return this.props.children
  }
}

export interface FilePreviewHostViewProps {
  workspaceId: string
  workspacePath?: string
  path: string
  sessionId?: string
  officeEngine?: WorkbenchOfficeEngine
  slots?: SlotsServiceLike
}

export function FilePreviewHostView({
  workspaceId,
  workspacePath,
  path,
  sessionId,
  officeEngine = 'builtin',
  slots,
}: FilePreviewHostViewProps) {
  const [meta, setMeta] = useState<FileMetaResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [docSlotVersion, setDocSlotVersion] = useState(0)
  const [forceBuiltin, setForceBuiltin] = useState(false)

  useEffect(() => {
    setForceBuiltin(false)
  }, [workspaceId, path, officeEngine])

  useEffect(() => {
    if (!slots) return
    return slots.subscribe(FAST_OFFICE_SLOT_NAME, () => setDocSlotVersion((v) => v + 1))
  }, [slots])

  const fastOfficeEntry = useMemo(() => {
    void docSlotVersion
    if (!slots) return undefined
    try {
      return slots
        .entriesOfSlot(FAST_OFFICE_SLOT_NAME)
        .find((e) => (e.options?.key ?? e.key) === FAST_OFFICE_SLOT_KEY)
    } catch {
      return undefined
    }
  }, [slots, docSlotVersion])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setMeta(null)

    fetchFileMeta(workspaceId, path, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setMeta(res)
        setLoading(false)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })

    return () => controller.abort()
  }, [workspaceId, path, reloadKey])

  const fileName = path.split('/').pop() || path
  const displayName = stripFileExtension(fileName)
  const displayPath = stripFileExtension(path)
  const downloadHref = fileRawUrl(workspaceId, path, true)

  const extLower = (meta?.ext || fileName.split('.').pop() || '').toLowerCase()
  const effectiveSessionId = sessionId || (workspacePath ? `wb-${workspaceId}` : undefined)
  const isFastOfficeCandidate = officeEngine === 'fast-office' && !forceBuiltin && FAST_OFFICE_EXTS.has(extLower)
  const canUseFastOffice = Boolean(isFastOfficeCandidate && fastOfficeEntry && effectiveSessionId)
  const fastOfficeFallbackNotice = isFastOfficeCandidate && !canUseFastOffice
    ? !fastOfficeEntry
      ? '当前已选择 dsh-fast-office 引擎，但未检测到已启用的 dsh-fast-office 插件，已自动降级为内置只读预览。'
      : '当前工作空间暂无可用路径或会话，无法启用 dsh-fast-office 编辑，已自动降级为内置只读预览。'
    : null

  const rendererContent = useMemo(
    () => ({
      kind: 'renderer' as const,
      revision: reloadKey,
      loaded: () => {},
      failed: () => {},
      reload: () => setReloadKey((k) => k + 1),
    }),
    [reloadKey],
  )

  const fastOfficeResourceAddress = useMemo(
    () => (canUseFastOffice && effectiveSessionId ? buildSessionResourceAddress(effectiveSessionId, path) : ''),
    [canUseFastOffice, effectiveSessionId, path],
  )

  const FastOfficeComp = fastOfficeEntry?.component

  return (
    <div className="dsh-wb-preview-wrap" data-testid="wb-file-preview">
      <div className="dsh-wb-preview-toolbar">
        <div className="dsh-wb-preview-file">
          <FileIcon filename={fileName} size={16} />
          <span className="dsh-wb-preview-name" title={fileName}>{displayName}</span>
          <span className="dsh-wb-preview-path" title={path}>{displayPath}</span>
          {meta && <span className="dsh-wb-pill">{formatBytes(meta.size)}</span>}
          {canUseFastOffice && <span className="dsh-wb-pill">dsh-fast-office</span>}
        </div>
        <div className="dsh-wb-preview-actions">
          <button
            type="button"
            className="dsh-wb-btn dsh-wb-btn-sm"
            onClick={() => setReloadKey((k) => k + 1)}
            title="刷新预览"
          >
            刷新
          </button>
          <a className="dsh-wb-btn dsh-wb-btn-sm" href={downloadHref} download={fileName}>
            下载
          </a>
        </div>
      </div>

      {fastOfficeFallbackNotice && (
        <div className="dsh-wb-fallback-bar" data-testid="wb-fast-office-fallback-notice">
          {fastOfficeFallbackNotice}
        </div>
      )}

      <div className="dsh-wb-preview-body" data-mode={canUseFastOffice ? 'fast-office' : 'builtin'}>
        {loading ? (
          <div className="dsh-wb-empty">
            <p className="dsh-wb-empty-desc">正在加载「{displayName}」...</p>
          </div>
        ) : error || !meta ? (
          <div className="dsh-wb-empty" data-testid="wb-file-error">
            <p className="dsh-wb-empty-title">文件无法打开</p>
            <p className="dsh-wb-empty-desc">{error || '文件可能已被移动或删除。'}（路径：{path}）</p>
          </div>
        ) : canUseFastOffice && FastOfficeComp ? (
          <div className="dsh-wb-fast-office-wrap" data-testid="wb-fast-office-view">
            <FastOfficeErrorBoundary onFallback={() => setForceBuiltin(true)}>
              <FastOfficeComp
                resourceAddress={fastOfficeResourceAddress}
                content={rendererContent}
                cwd={workspacePath}
              />
            </FastOfficeErrorBoundary>
          </div>
        ) : meta.previewKind === 'office-pdf' ? (
          <OfficePdfViewer workspaceId={workspaceId} path={path} name={meta.name} ext={meta.ext} reloadKey={reloadKey} />
        ) : meta.previewKind === 'pdf' ? (
          <iframe
            className="dsh-wb-iframe"
            src={`${fileRawUrl(workspaceId, path)}&_r=${reloadKey}`}
            title={meta.name}
            data-testid="wb-pdf-frame"
          />
        ) : meta.previewKind === 'excel' ? (
          <ExcelViewer workspaceId={workspaceId} path={path} ext={meta.ext} reloadKey={reloadKey} />
        ) : meta.previewKind === 'markdown' ? (
          <MarkdownViewer text={meta.text ?? ''} />
        ) : meta.previewKind === 'drawio' ? (
          <DrawioViewer xml={meta.text ?? ''} name={meta.name} />
        ) : meta.previewKind === 'image' ? (
          <div className="dsh-wb-image-wrap" data-testid="wb-image-view">
            <img src={`${fileRawUrl(workspaceId, path)}&_r=${reloadKey}`} alt={meta.name} />
          </div>
        ) : meta.previewKind === 'html' ? (
          <iframe
            className="dsh-wb-iframe"
            sandbox="allow-scripts"
            src={`${fileRawUrl(workspaceId, path)}&_r=${reloadKey}`}
            title={meta.name}
            data-testid="wb-html-frame"
          />
        ) : meta.previewKind === 'code' || meta.previewKind === 'text' ? (
          <CodeViewer text={meta.text ?? ''} ext={meta.ext} />
        ) : (
          <div className="dsh-wb-empty" data-testid="wb-unsupported-file">
            <FileIcon filename={meta.name} size={40} />
            <p className="dsh-wb-empty-title">暂不支持直接预览此格式文件</p>
            <p className="dsh-wb-empty-desc">
              文件：{meta.name}（{formatBytes(meta.size)}）<br />
              路径：{path}
            </p>
            <a className="dsh-wb-btn dsh-wb-btn-primary" href={downloadHref} download={meta.name}>
              下载文件到本地查看
            </a>
          </div>
        )}
      </div>
    </div>
  )
}
