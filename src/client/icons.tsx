import React from 'react'
import type { WorkbenchIconId } from '../shared/types.js'

interface IconProps {
  size?: number
  className?: string
}

export function IconWorkbench({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <line x1="9" y1="4" x2="9" y2="20" />
      <line x1="13" y1="9" x2="17" y2="9" />
      <line x1="13" y1="13" x2="17" y2="13" />
    </svg>
  )
}

export const WORKBENCH_ICON_META: ReadonlyArray<{ id: WorkbenchIconId; label: string }> = [
  { id: 'workbench', label: '工作台' },
  { id: 'database', label: '数据治理' },
  { id: 'video', label: '视频剪辑' },
  { id: 'code', label: '研发编程' },
  { id: 'chart', label: '数据分析' },
  { id: 'folder', label: '文档资料' },
  { id: 'sparkles', label: 'AI 创意' },
  { id: 'book', label: '知识库' },
  { id: 'rocket', label: '项目推进' },
  { id: 'briefcase', label: '办公事务' },
  { id: 'shield', label: '安全合规' },
  { id: 'globe', label: '运营协同' },
]

export function WorkbenchIcon({
  icon,
  size = 16,
  className,
}: IconProps & { icon?: WorkbenchIconId | string }) {
  switch (icon) {
    case 'database':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
          <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
        </svg>
      )
    case 'video':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
          <line x1="7" y1="4.5" x2="7" y2="19.5" />
          <line x1="17" y1="4.5" x2="17" y2="19.5" />
          <polygon points="10.5 9.5 15 12 10.5 14.5 10.5 9.5" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'code':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <polyline points="8 7 3 12 8 17" />
          <polyline points="16 7 21 12 16 17" />
          <line x1="14" y1="5" x2="10" y2="19" />
        </svg>
      )
    case 'chart':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <line x1="4" y1="20" x2="20" y2="20" />
          <rect x="6" y="12" width="3" height="8" rx="0.8" />
          <rect x="11" y="7" width="3" height="13" rx="0.8" />
          <rect x="16" y="4" width="3" height="16" rx="0.8" />
        </svg>
      )
    case 'folder':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
        </svg>
      )
    case 'sparkles':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
          <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
        </svg>
      )
    case 'book':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16z" />
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
        </svg>
      )
    case 'rocket':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <path d="M14.5 4.5c2.8-1 5-1 5-1s0 2.2-1 5c-1.1 3-3.5 5.4-6.5 6.5l-3-3c1.1-3 3.5-5.4 6.5-6.5z" />
          <path d="M9 12l-4 1 1-4" />
          <path d="M12 15l-1 4 4-1" />
          <circle cx="15" cy="9" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'briefcase':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <rect x="3" y="7" width="18" height="13" rx="2.5" />
          <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <line x1="3" y1="12.5" x2="21" y2="12.5" />
        </svg>
      )
    case 'shield':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
          <polyline points="9 12 11 14 15.5 9.5" />
        </svg>
      )
    case 'globe':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
          <circle cx="12" cy="12" r="9" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
          <line x1="3" y1="12" x2="21" y2="12" />
        </svg>
      )
    default:
      return <IconWorkbench size={size} className={className} />
  }
}

export function IconTodo({ size = 12, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="2" y="2" width="12" height="12" rx="2.5" />
      <polyline points="5 8.2 7.2 10.4 11.2 5.8" />
    </svg>
  )
}

export function IconSchedule({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#8b5cf6" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="12" cy="13" r="8" />
      <polyline points="12 9 12 13 15 15" />
      <line x1="5" y1="3" x2="2" y2="6" />
      <line x1="19" y1="3" x2="22" y2="6" />
    </svg>
  )
}

export function IconWorkspace({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#3b82f6" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="rgba(59,130,246,0.12)" />
      <circle cx="12" cy="13" r="2" fill="#3b82f6" stroke="none" />
    </svg>
  )
}

export function IconSession({ size = 16, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 0 1-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" fill="rgba(16,185,129,0.1)" />
      <circle cx="9" cy="12" r="1" fill="#10b981" stroke="none" />
      <circle cx="12" cy="12" r="1" fill="#10b981" stroke="none" />
      <circle cx="15" cy="12" r="1" fill="#10b981" stroke="none" />
    </svg>
  )
}

export function IconFolder({ size = 16, open = false, className }: IconProps & { open?: boolean }) {
  if (open) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H5.5a1.5 1.5 0 0 0-1.45 1.12L2.5 17.5" />
        <path d="M4.05 11.5h17.4a1 1 0 0 1 .97 1.24l-1.4 5.5A2 2 0 0 1 19.08 19H4a2 2 0 0 1-1.95-2.45l1.1-4.27a1 1 0 0 1 .9-.78z" fill="rgba(245,158,11,0.16)" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="rgba(245,158,11,0.15)" />
    </svg>
  )
}

function fileExt(filename: string): string {
  const base = filename.split('/').pop()?.toLowerCase() ?? ''
  const idx = base.lastIndexOf('.')
  return idx >= 0 ? base.slice(idx + 1) : ''
}

function BadgeFileIcon({
  size = 16,
  color,
  label,
  className,
}: {
  size?: number
  color: string
  label: string
  className?: string
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
      <path d="M5 3h9l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="rgba(128,128,128,0.08)" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M14 3v5h5" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
      <rect x="4" y="12.5" width="16" height="7.5" rx="1.8" fill={color} />
      <text x="12" y="18.2" textAnchor="middle" fill="#ffffff" fontSize={label.length > 2 ? '5.4' : '6.4'} fontWeight="700" fontFamily="system-ui, sans-serif">
        {label}
      </text>
    </svg>
  )
}

export function FileIcon({ filename, size = 16, className }: { filename: string; size?: number; className?: string }) {
  const ext = fileExt(filename)
  if (ext === 'doc' || ext === 'docx') {
    return <BadgeFileIcon size={size} color="#2563eb" label="W" className={className} />
  }
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv' || ext === 'tsv') {
    return <BadgeFileIcon size={size} color="#16a34a" label={ext === 'csv' || ext === 'tsv' ? 'CSV' : 'X'} className={className} />
  }
  if (ext === 'ppt' || ext === 'pptx') {
    return <BadgeFileIcon size={size} color="#ea580c" label="P" className={className} />
  }
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') {
    return <BadgeFileIcon size={size} color="#0284c7" label="MD" className={className} />
  }
  if (ext === 'drawio') {
    return <BadgeFileIcon size={size} color="#d97706" label="DIO" className={className} />
  }
  if (ext === 'pdf') {
    return <BadgeFileIcon size={size} color="#dc2626" label="PDF" className={className} />
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg'].includes(ext)) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#ec4899" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <rect x="3" y="4" width="18" height="16" rx="2" fill="rgba(236,72,153,0.1)" />
        <circle cx="8.5" cy="9.5" r="1.5" fill="#ec4899" stroke="none" />
        <path d="M21 16l-5-5-4 4-2.5-2.5L3 19" />
      </svg>
    )
  }
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'java', 'json', 'yaml', 'yml', 'html', 'htm', 'css', 'sql', 'sh'].includes(ext)) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#6366f1" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <path d="M5 3h9l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="rgba(99,102,241,0.08)" />
        <polyline points="9.5 13 7.5 15 9.5 17" />
        <polyline points="14.5 13 16.5 15 14.5 17" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M5 3h9l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14 3v5h5" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="13" y2="17" />
    </svg>
  )
}

export function IconChevron({ size = 12, expanded = false, className }: IconProps & { expanded?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 120ms ease' }}
    >
      <polyline points="6 4 10 8 6 12" />
    </svg>
  )
}

export function IconGrip({ size = 14, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" className={className}>
      <circle cx="5.5" cy="3.5" r="1.1" />
      <circle cx="10.5" cy="3.5" r="1.1" />
      <circle cx="5.5" cy="8" r="1.1" />
      <circle cx="10.5" cy="8" r="1.1" />
      <circle cx="5.5" cy="12.5" r="1.1" />
      <circle cx="10.5" cy="12.5" r="1.1" />
    </svg>
  )
}
