import { readFile } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'

export type OfficeFallbackData =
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

interface ZipEntry {
  name: string
  compression: number
  compressedSize: number
  localHeaderOffset: number
}

function readZipEntries(buf: Buffer): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>()
  // Find End of Central Directory (PK\x05\x06)
  let eocdOffset = -1
  const minSearch = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minSearch; i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid ZIP archive')

  const totalEntries = buf.readUInt16LE(eocdOffset + 10)
  let ptr = buf.readUInt32LE(eocdOffset + 16)
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) break
    const compression = buf.readUInt16LE(ptr + 10)
    const compressedSize = buf.readUInt32LE(ptr + 20)
    const nameLen = buf.readUInt16LE(ptr + 28)
    const extraLen = buf.readUInt16LE(ptr + 30)
    const commentLen = buf.readUInt16LE(ptr + 32)
    const localHeaderOffset = buf.readUInt32LE(ptr + 42)
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8')
    entries.set(name, { name, compression, compressedSize, localHeaderOffset })
    ptr += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function extractZipText(buf: Buffer, entry: ZipEntry): string {
  const off = entry.localHeaderOffset
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`Corrupt ZIP local header for ${entry.name}`)
  }
  const nameLen = buf.readUInt16LE(off + 26)
  const extraLen = buf.readUInt16LE(off + 28)
  const dataStart = off + 30 + nameLen + extraLen
  const compressed = buf.subarray(dataStart, dataStart + entry.compressedSize)
  if (entry.compression === 0) return compressed.toString('utf8')
  if (entry.compression === 8) return inflateRawSync(compressed).toString('utf8')
  throw new Error(`Unsupported ZIP compression method ${entry.compression}`)
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
}

function extractParagraphText(xml: string, tagRegex: RegExp): string {
  const parts: string[] = []
  let m: RegExpExecArray | null
  const re = new RegExp(tagRegex.source, 'g')
  while ((m = re.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1]))
  }
  return parts.join('')
}

function parseDocxXml(xml: string): OfficeFallbackData {
  const blocks: Extract<OfficeFallbackData, { kind: 'docx' }>['blocks'] = []
  // Match top-level tables or paragraphs inside body
  const bodyMatch = xml.match(/<w:body[^>]*>([\s\S]*?)<\/w:body>/)
  const body = bodyMatch ? bodyMatch[1] : xml

  const tokenRe = /<w:tbl[\s>][\s\S]*?<\/w:tbl>|<w:p(?:[\s>][\s\S]*?<\/w:p>|\/>)/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(body)) !== null) {
    const chunk = match[0]
    if (chunk.startsWith('<w:tbl')) {
      const rows: string[][] = []
      const rowRe = /<w:tr[\s>][\s\S]*?<\/w:tr>/g
      let rm: RegExpExecArray | null
      while ((rm = rowRe.exec(chunk)) !== null) {
        const cells: string[] = []
        const cellRe = /<w:tc[\s>][\s\S]*?<\/w:tc>/g
        let cm: RegExpExecArray | null
        while ((cm = cellRe.exec(rm[0])) !== null) {
          const pTexts: string[] = []
          const pRe = /<w:p(?:[\s>][\s\S]*?<\/w:p>|\/>)/g
          let pm: RegExpExecArray | null
          while ((pm = pRe.exec(cm[0])) !== null) {
            const t = extractParagraphText(pm[0], /<w:t[^>]*>([\s\S]*?)<\/w:t>/)
            if (t) pTexts.push(t)
          }
          cells.push(pTexts.join('\n'))
        }
        if (cells.length > 0) rows.push(cells)
      }
      if (rows.length > 0) blocks.push({ type: 'table', rows })
    } else {
      const text = extractParagraphText(chunk, /<w:t[^>]*>([\s\S]*?)<\/w:t>/).trim()
      if (!text) continue
      const styleMatch = chunk.match(/<w:pStyle\s+w:val=["']([^"']+)["']/)
      const style = styleMatch?.[1] ?? ''
      const headingMatch = style.match(/^(?:Heading|heading|标题\s*)(\d)/)
      if (headingMatch) {
        blocks.push({ type: 'heading', level: Math.min(6, Math.max(1, Number(headingMatch[1]))), text })
      } else if (/^Title$/i.test(style)) {
        blocks.push({ type: 'heading', level: 1, text })
      } else {
        blocks.push({ type: 'paragraph', text })
      }
    }
  }
  return { kind: 'docx', blocks }
}

function parsePptxZip(buf: Buffer, entries: Map<string, ZipEntry>): OfficeFallbackData {
  const slideNames = [...entries.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0)
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0)
      return na - nb
    })

  const slides = slideNames.map((name, idx) => {
    const xml = extractZipText(buf, entries.get(name)!)
    const lines: string[] = []
    const pRe = /<a:p(?:[\s>][\s\S]*?<\/a:p>|\/>)/g
    let pm: RegExpExecArray | null
    while ((pm = pRe.exec(xml)) !== null) {
      const line = extractParagraphText(pm[0], /<a:t[^>]*>([\s\S]*?)<\/a:t>/).trim()
      if (line) lines.push(line)
    }
    const title = lines[0] ?? `幻灯片 ${idx + 1}`
    return { index: idx + 1, title, lines: lines.slice(1) }
  })

  return { kind: 'pptx', slides }
}

export async function parseOfficeFallback(absPath: string, ext: 'docx' | 'pptx'): Promise<OfficeFallbackData> {
  const buf = await readFile(absPath)
  const entries = readZipEntries(buf)
  if (ext === 'docx') {
    const docEntry = entries.get('word/document.xml')
    if (!docEntry) throw new Error('Missing word/document.xml in .docx file')
    return parseDocxXml(extractZipText(buf, docEntry))
  }
  return parsePptxZip(buf, entries)
}
