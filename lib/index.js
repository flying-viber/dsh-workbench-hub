// src/host/index.ts
import { stat as stat2 } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, posix as posix2 } from "node:path";
import { defineDomain } from "@deepseek-ai/dsh-storage-domain";
import { OfficeSourceKey } from "@deepseek-ai/dsh-office-kit";

// src/shared/types.ts
var DEFAULT_WORKBENCH_CONFIG = {
  version: 1,
  showSchedule: false,
  workspaces: []
};

// src/host/workspace-fs.ts
import { createReadStream } from "node:fs";
import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
var MAX_LIST_ENTRIES = 2e3;
var MAX_SCAN_ENTRIES = 4e3;
var MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;
var MAX_RAW_SERVE_BYTES = 50 * 1024 * 1024;
var OFFICE_EXTS = /* @__PURE__ */ new Set(["doc", "docx", "ppt", "pptx"]);
var EXCEL_EXTS = /* @__PURE__ */ new Set(["xlsx", "xls", "csv", "tsv"]);
var MARKDOWN_EXTS = /* @__PURE__ */ new Set(["md", "markdown", "mdx"]);
var IMAGE_EXTS = /* @__PURE__ */ new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg"]);
var HTML_EXTS = /* @__PURE__ */ new Set(["html", "htm"]);
var CODE_EXTS = /* @__PURE__ */ new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "xml",
  "css",
  "scss",
  "sass",
  "less",
  "py",
  "pyi",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "scala",
  "c",
  "h",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "cs",
  "rb",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "sql",
  "graphql",
  "gql",
  "proto",
  "dockerfile",
  "makefile",
  "vue",
  "svelte",
  "astro",
  "lua",
  "r",
  "swift",
  "dart",
  "zig"
]);
var TEXT_EXTS = /* @__PURE__ */ new Set([
  "txt",
  "log",
  "ini",
  "conf",
  "cfg",
  "rst",
  "tex",
  "diff",
  "patch",
  "properties",
  "env"
]);
function isHiddenName(name2) {
  return name2.startsWith(".");
}
function normalizeRelPosix(input) {
  if (typeof input !== "string") return null;
  const normalized = input.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  if (normalized === "") return "";
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.includes("\0")) return null;
    if (isHiddenName(part)) return null;
  }
  return parts.join("/");
}
async function resolveSafePath(workspaceRoot, relPosix) {
  const norm = normalizeRelPosix(relPosix);
  if (norm === null) {
    return { ok: false, code: "invalid-path", message: "Invalid or hidden path" };
  }
  let realRoot;
  try {
    realRoot = await realpath(workspaceRoot);
  } catch {
    return { ok: false, code: "workspace-missing", message: "Workspace directory does not exist" };
  }
  const candidate = norm === "" ? realRoot : resolve(realRoot, ...norm.split("/"));
  if (candidate !== realRoot && !candidate.startsWith(realRoot + sep)) {
    return { ok: false, code: "path-escape", message: "Path escapes workspace root" };
  }
  let realTarget;
  try {
    realTarget = await realpath(candidate);
  } catch {
    return { ok: false, code: "not-found", message: "Path not found" };
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    return { ok: false, code: "symlink-escape", message: "Symlink escapes workspace root" };
  }
  const relOs = relative(realRoot, realTarget);
  if (relOs !== "") {
    const segs = relOs.split(sep);
    if (segs.some((s) => isHiddenName(s))) {
      return { ok: false, code: "hidden-path", message: "Hidden files and directories are excluded" };
    }
  }
  return { ok: true, absPath: realTarget, realRoot, relPosix: norm };
}
async function listWorkspaceDirectory(workspaceId, workspaceRoot, relDir) {
  const resolved = await resolveSafePath(workspaceRoot, relDir);
  if (!resolved.ok) {
    throw Object.assign(new Error(resolved.message), { statusCode: resolved.code === "not-found" ? 404 : 400 });
  }
  const st = await stat(resolved.absPath);
  if (!st.isDirectory()) {
    throw Object.assign(new Error("Target is not a directory"), { statusCode: 400 });
  }
  const dirents = await readdir(resolved.absPath, { withFileTypes: true });
  const entries = [];
  let truncated = false;
  for (const dirent of dirents) {
    if (isHiddenName(dirent.name)) continue;
    let type = null;
    let size;
    let mtimeMs;
    const childAbs = join(resolved.absPath, dirent.name);
    try {
      const lst = await lstat(childAbs);
      const targetStat = lst.isSymbolicLink() ? await stat(childAbs) : lst;
      if (lst.isSymbolicLink()) {
        const realChild = await realpath(childAbs);
        if (realChild !== resolved.realRoot && !realChild.startsWith(resolved.realRoot + sep)) {
          continue;
        }
      }
      if (targetStat.isDirectory()) {
        type = "directory";
        mtimeMs = targetStat.mtimeMs;
      } else if (targetStat.isFile()) {
        type = "file";
        size = targetStat.size;
        mtimeMs = targetStat.mtimeMs;
      }
    } catch {
      continue;
    }
    if (!type) continue;
    const childRel = resolved.relPosix ? `${resolved.relPosix}/${dirent.name}` : dirent.name;
    entries.push({ name: dirent.name, path: childRel, type, size, mtimeMs });
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      break;
    }
  }
  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, void 0, { sensitivity: "base" });
  });
  return {
    workspaceId,
    dir: resolved.relPosix,
    entries,
    truncated
  };
}
async function scanWorkspaceEntries(workspaceId, workspaceRoot) {
  let realRoot;
  try {
    realRoot = await realpath(workspaceRoot);
    const st = await stat(realRoot);
    if (!st.isDirectory()) {
      return { workspaceId, files: [], folders: [], truncated: false };
    }
  } catch {
    return { workspaceId, files: [], folders: [], truncated: false };
  }
  const files = [];
  const folders = [];
  const queue = [{ abs: realRoot, rel: "" }];
  let truncated = false;
  let total = 0;
  while (queue.length > 0 && !truncated) {
    const current = queue.shift();
    let dirents;
    try {
      dirents = await readdir(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name, void 0, { sensitivity: "base" }));
    for (const dirent of dirents) {
      if (isHiddenName(dirent.name)) continue;
      const childAbs = join(current.abs, dirent.name);
      const childRel = current.rel ? `${current.rel}/${dirent.name}` : dirent.name;
      try {
        const lst = await lstat(childAbs);
        const targetStat = lst.isSymbolicLink() ? await stat(childAbs) : lst;
        if (lst.isSymbolicLink()) {
          const realChild = await realpath(childAbs);
          if (realChild !== realRoot && !realChild.startsWith(realRoot + sep)) {
            continue;
          }
        }
        if (targetStat.isDirectory()) {
          folders.push({
            name: dirent.name,
            path: childRel,
            type: "directory",
            mtimeMs: targetStat.mtimeMs
          });
          if (dirent.name !== "node_modules") {
            queue.push({ abs: childAbs, rel: childRel });
          }
          total++;
        } else if (targetStat.isFile()) {
          files.push({
            name: dirent.name,
            path: childRel,
            type: "file",
            size: targetStat.size,
            mtimeMs: targetStat.mtimeMs
          });
          total++;
        }
      } catch {
        continue;
      }
      if (total >= MAX_SCAN_ENTRIES) {
        truncated = true;
        break;
      }
    }
  }
  return { workspaceId, files, folders, truncated };
}
async function validateWorkspacePath(workspaceRoot, kind, relPosix) {
  const resolved = await resolveSafePath(workspaceRoot, relPosix);
  if (!resolved.ok) return false;
  try {
    const st = await stat(resolved.absPath);
    return kind === "folder" ? st.isDirectory() : st.isFile();
  } catch {
    return false;
  }
}
function extensionOf(filePath) {
  const base = posix.basename(filePath).toLowerCase();
  if (base === "dockerfile") return "dockerfile";
  if (base === "makefile") return "makefile";
  const ext = extname(base);
  return ext.startsWith(".") ? ext.slice(1) : ext;
}
function classifyByExtension(filePath) {
  const ext = extensionOf(filePath);
  if (OFFICE_EXTS.has(ext)) return "office-pdf";
  if (ext === "pdf") return "pdf";
  if (EXCEL_EXTS.has(ext)) return "excel";
  if (MARKDOWN_EXTS.has(ext)) return "markdown";
  if (ext === "drawio") return "drawio";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (HTML_EXTS.has(ext)) return "html";
  if (CODE_EXTS.has(ext)) return "code";
  if (TEXT_EXTS.has(ext)) return "text";
  return "maybe-text";
}
function isLikelyTextBuffer(buf) {
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}
async function readFileMetaAndContent(workspaceId, workspaceRoot, relPath) {
  const resolved = await resolveSafePath(workspaceRoot, relPath);
  if (!resolved.ok) {
    throw Object.assign(new Error(resolved.message), { statusCode: resolved.code === "not-found" ? 404 : 400 });
  }
  const st = await stat(resolved.absPath);
  if (!st.isFile()) {
    throw Object.assign(new Error("Not a regular file"), { statusCode: 400 });
  }
  const name2 = posix.basename(resolved.relPosix);
  const ext = extensionOf(resolved.relPosix);
  let previewKind = classifyByExtension(resolved.relPosix);
  const needsText = previewKind === "markdown" || previewKind === "code" || previewKind === "text" || previewKind === "drawio" || previewKind === "maybe-text";
  if (!needsText) {
    return {
      workspaceId,
      path: resolved.relPosix,
      name: name2,
      ext,
      size: st.size,
      mtimeMs: st.mtimeMs,
      previewKind
    };
  }
  const fh = await open(resolved.absPath, "r");
  try {
    const readLen = Math.min(st.size, MAX_TEXT_READ_BYTES);
    const buf = Buffer.allocUnsafe(readLen);
    let offset = 0;
    while (offset < readLen) {
      const { bytesRead } = await fh.read(buf, offset, readLen - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const slice = offset === readLen ? buf : buf.subarray(0, offset);
    if (previewKind === "maybe-text") {
      if (!isLikelyTextBuffer(slice)) {
        return {
          workspaceId,
          path: resolved.relPosix,
          name: name2,
          ext,
          size: st.size,
          mtimeMs: st.mtimeMs,
          previewKind: "unsupported"
        };
      }
      previewKind = "text";
    }
    return {
      workspaceId,
      path: resolved.relPosix,
      name: name2,
      ext,
      size: st.size,
      mtimeMs: st.mtimeMs,
      previewKind,
      text: slice.toString("utf8"),
      truncated: st.size > MAX_TEXT_READ_BYTES
    };
  } finally {
    await fh.close();
  }
}
async function readBoundedFileBytes(absPath, maxBytes, expectedVersion, signal) {
  signal.throwIfAborted();
  const st = await stat(absPath);
  if (!st.isFile()) {
    throw new Error("Not a regular file");
  }
  const actualVersion = `${st.mtimeMs}:${st.size}`;
  if (actualVersion !== expectedVersion) {
    throw new Error("Source file changed");
  }
  if (st.size > maxBytes) {
    throw new Error(`File size (${st.size}) exceeds maxBytes (${maxBytes})`);
  }
  const fh = await open(absPath, "r");
  try {
    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      signal.throwIfAborted();
      const { bytesRead } = await fh.read(buf, offset, st.size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, offset),
      version: actualVersion
    };
  } finally {
    await fh.close();
  }
}
function mimeTypeForExtension(ext) {
  switch (ext.toLowerCase()) {
    case "pdf":
      return "application/pdf";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "ico":
      return "image/x-icon";
    case "avif":
      return "image/avif";
    case "svg":
      return "image/svg+xml";
    case "html":
    case "htm":
      return "text/html; charset=utf-8";
    case "json":
      return "application/json; charset=utf-8";
    case "md":
    case "markdown":
      return "text/markdown; charset=utf-8";
    case "csv":
      return "text/csv; charset=utf-8";
    case "tsv":
      return "text/tab-separated-values; charset=utf-8";
    case "txt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}
async function pipeRawFile(absPath, size, mimeType, downloadName, response) {
  if (!downloadName && size > MAX_RAW_SERVE_BYTES) {
    response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "File too large for inline preview" }));
    return;
  }
  const headers = {
    "cache-control": "no-store",
    "content-type": mimeType,
    "content-length": size,
    "x-content-type-options": "nosniff"
  };
  if (downloadName) {
    const encoded = encodeURIComponent(downloadName);
    headers["content-disposition"] = `attachment; filename*=UTF-8''${encoded}`;
  }
  response.writeHead(200, headers);
  await new Promise((resolvePipe, rejectPipe) => {
    const stream = createReadStream(absPath);
    stream.on("error", rejectPipe);
    response.on("close", () => {
      stream.destroy();
      resolvePipe();
    });
    stream.on("end", resolvePipe);
    stream.pipe(response);
  });
}

// src/host/office-fallback.ts
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
function readZipEntries(buf) {
  const entries = /* @__PURE__ */ new Map();
  let eocdOffset = -1;
  const minSearch = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minSearch; i--) {
    if (buf[i] === 80 && buf[i + 1] === 75 && buf[i + 2] === 5 && buf[i + 3] === 6) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("Invalid ZIP archive");
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let ptr = buf.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 33639248) break;
    const compression = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const name2 = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    entries.set(name2, { name: name2, compression, compressedSize, localHeaderOffset });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
function extractZipText(buf, entry) {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 67324752) {
    throw new Error(`Corrupt ZIP local header for ${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const compressed = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.compression === 0) return compressed.toString("utf8");
  if (entry.compression === 8) return inflateRawSync(compressed).toString("utf8");
  throw new Error(`Unsupported ZIP compression method ${entry.compression}`);
}
function decodeXmlEntities(str) {
  return str.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}
function extractParagraphText(xml, tagRegex) {
  const parts = [];
  let m;
  const re = new RegExp(tagRegex.source, "g");
  while ((m = re.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join("");
}
function parseDocxXml(xml) {
  const blocks = [];
  const bodyMatch = xml.match(/<w:body[^>]*>([\s\S]*?)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const tokenRe = /<w:tbl[\s>][\s\S]*?<\/w:tbl>|<w:p(?:[\s>][\s\S]*?<\/w:p>|\/>)/g;
  let match;
  while ((match = tokenRe.exec(body)) !== null) {
    const chunk = match[0];
    if (chunk.startsWith("<w:tbl")) {
      const rows = [];
      const rowRe = /<w:tr[\s>][\s\S]*?<\/w:tr>/g;
      let rm;
      while ((rm = rowRe.exec(chunk)) !== null) {
        const cells = [];
        const cellRe = /<w:tc[\s>][\s\S]*?<\/w:tc>/g;
        let cm;
        while ((cm = cellRe.exec(rm[0])) !== null) {
          const pTexts = [];
          const pRe = /<w:p(?:[\s>][\s\S]*?<\/w:p>|\/>)/g;
          let pm;
          while ((pm = pRe.exec(cm[0])) !== null) {
            const t = extractParagraphText(pm[0], /<w:t[^>]*>([\s\S]*?)<\/w:t>/);
            if (t) pTexts.push(t);
          }
          cells.push(pTexts.join("\n"));
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) blocks.push({ type: "table", rows });
    } else {
      const text = extractParagraphText(chunk, /<w:t[^>]*>([\s\S]*?)<\/w:t>/).trim();
      if (!text) continue;
      const styleMatch = chunk.match(/<w:pStyle\s+w:val=["']([^"']+)["']/);
      const style = styleMatch?.[1] ?? "";
      const headingMatch = style.match(/^(?:Heading|heading|标题\s*)(\d)/);
      if (headingMatch) {
        blocks.push({ type: "heading", level: Math.min(6, Math.max(1, Number(headingMatch[1]))), text });
      } else if (/^Title$/i.test(style)) {
        blocks.push({ type: "heading", level: 1, text });
      } else {
        blocks.push({ type: "paragraph", text });
      }
    }
  }
  return { kind: "docx", blocks };
}
function parsePptxZip(buf, entries) {
  const slideNames = [...entries.keys()].filter((name2) => /^ppt\/slides\/slide\d+\.xml$/i.test(name2)).sort((a, b) => {
    const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
    const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
    return na - nb;
  });
  const slides = slideNames.map((name2, idx) => {
    const xml = extractZipText(buf, entries.get(name2));
    const lines = [];
    const pRe = /<a:p(?:[\s>][\s\S]*?<\/a:p>|\/>)/g;
    let pm;
    while ((pm = pRe.exec(xml)) !== null) {
      const line = extractParagraphText(pm[0], /<a:t[^>]*>([\s\S]*?)<\/a:t>/).trim();
      if (line) lines.push(line);
    }
    const title = lines[0] ?? `\u5E7B\u706F\u7247 ${idx + 1}`;
    return { index: idx + 1, title, lines: lines.slice(1) };
  });
  return { kind: "pptx", slides };
}
async function parseOfficeFallback(absPath, ext) {
  const buf = await readFile(absPath);
  const entries = readZipEntries(buf);
  if (ext === "docx") {
    const docEntry = entries.get("word/document.xml");
    if (!docEntry) throw new Error("Missing word/document.xml in .docx file");
    return parseDocxXml(extractZipText(buf, docEntry));
  }
  return parsePptxZip(buf, entries);
}

// src/host/index.ts
var require2 = createRequire(import.meta.url);
var z = (() => {
  try {
    return require2("zod").z;
  } catch {
    const storageDomainPkg = require2.resolve("@deepseek-ai/dsh-storage-domain/package.json");
    const zodPath = require2.resolve("zod", { paths: [dirname(storageDomainPkg)] });
    return require2(zodPath).z;
  }
})();
var ROUTE_PREFIX = "/dsh-workbench/api";
var MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
var workbenchItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["session", "file", "folder"]),
  target: z.string().min(1),
  cachedName: z.string().optional()
});
var workbenchWorkspaceSchema = z.object({
  workspaceId: z.string().min(1),
  cachedTitle: z.string().optional(),
  cachedPath: z.string().optional(),
  items: z.array(workbenchItemSchema)
});
var workbenchConfigSchema = z.object({
  version: z.literal(1),
  showSchedule: z.boolean(),
  workspaces: z.array(workbenchWorkspaceSchema)
});
var workbenchDomainSpec = defineDomain({
  name: "dsh_workbench",
  version: 1,
  global: {
    schema: workbenchConfigSchema,
    initial: DEFAULT_WORKBENCH_CONFIG
  },
  tables: {}
});
var name = "dsh-workbench-hub";
var inject = ["webServer", "workspaceRegistry", "storageDomain"];
function sendJson(response, status, payload) {
  if (response.headersSent) return;
  response.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(payload));
}
async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw Object.assign(new Error("Request body too large"), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
  }
}
function sanitizeConfig(input) {
  const seenWorkspaces = /* @__PURE__ */ new Set();
  const workspaces = [];
  for (const ws of input.workspaces) {
    if (seenWorkspaces.has(ws.workspaceId)) continue;
    seenWorkspaces.add(ws.workspaceId);
    const seenItems = /* @__PURE__ */ new Set();
    const items = [];
    for (const item of ws.items) {
      let target = item.target;
      if (item.kind === "file" || item.kind === "folder") {
        const norm = normalizeRelPosix(target);
        if (!norm) continue;
        target = norm;
      }
      const dedupeKey = `${item.kind}:${target}`;
      if (seenItems.has(dedupeKey)) continue;
      seenItems.add(dedupeKey);
      items.push({
        id: item.id,
        kind: item.kind,
        target,
        ...item.cachedName ? { cachedName: item.cachedName } : {}
      });
    }
    workspaces.push({
      workspaceId: ws.workspaceId,
      ...ws.cachedTitle ? { cachedTitle: ws.cachedTitle } : {},
      ...ws.cachedPath ? { cachedPath: ws.cachedPath } : {},
      items
    });
  }
  return {
    version: 1,
    showSchedule: Boolean(input.showSchedule),
    workspaces
  };
}
function apply(ctx) {
  ctx.inject(["settings"], (scoped) => {
    const settingsService = scoped.get("settings");
    if (typeof settingsService?.configure === "function") {
      try {
        scoped.effect(() => settingsService.configure({ auto: false }), "dsh-workbench: settings policy");
      } catch {
      }
    }
  });
  const domainPromise = ctx.storageDomain.open(workbenchDomainSpec);
  ctx.effect(() => () => {
    void domainPromise.then((domain) => domain.close()).catch(() => {
    });
  }, "dsh-workbench: storage domain lifetime");
  const handler = async (request, response) => {
    try {
      const connection = ctx.get("connection");
      const gate = connection?.requestRejection;
      if (typeof gate === "function") {
        let status;
        try {
          status = gate.call(connection, request);
        } catch {
          status = 403;
        }
        if (status !== void 0) {
          sendJson(response, status, { error: "refused" });
          return;
        }
      }
      const url = new URL(request.url ?? "/", "http://local");
      const subpath = url.pathname.slice(ROUTE_PREFIX.length) || "/";
      const method = (request.method ?? "GET").toUpperCase();
      if (subpath === "/config") {
        const domain = await domainPromise;
        if (method === "GET") {
          sendJson(response, 200, domain.global.get());
          return;
        }
        if (method === "PUT" || method === "POST") {
          const body = await readJsonBody(request);
          const parsed = workbenchConfigSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(response, 400, { error: "Invalid workbench config", issues: parsed.error.issues });
            return;
          }
          const sanitized = sanitizeConfig(parsed.data);
          await domain.global.set(sanitized);
          sendJson(response, 200, sanitized);
          return;
        }
        sendJson(response, 405, { error: "Method not allowed" });
        return;
      }
      if (subpath === "/workspaces" && method === "GET") {
        const registry = ctx.workspaceRegistry;
        const all = registry.list();
        const result = await Promise.all(
          all.map(async (ws) => ({
            id: ws.id,
            title: ws.title,
            path: ws.path,
            status: await ws.status(),
            sessionIds: [...ws.sessionIds]
          }))
        );
        sendJson(response, 200, { workspaces: result });
        return;
      }
      if (subpath === "/scan" && method === "GET") {
        const workspaceId = url.searchParams.get("workspaceId") ?? "";
        const ws = ctx.workspaceRegistry.get(workspaceId);
        if (!ws) {
          sendJson(response, 404, { error: "Workspace not found" });
          return;
        }
        const scanned = await scanWorkspaceEntries(ws.id, ws.path);
        sendJson(response, 200, scanned);
        return;
      }
      if (subpath === "/list" && method === "GET") {
        const workspaceId = url.searchParams.get("workspaceId") ?? "";
        const dir = url.searchParams.get("dir") ?? "";
        const ws = ctx.workspaceRegistry.get(workspaceId);
        if (!ws) {
          sendJson(response, 404, { error: "Workspace not found" });
          return;
        }
        const listing = await listWorkspaceDirectory(ws.id, ws.path, dir);
        sendJson(response, 200, listing);
        return;
      }
      if (subpath === "/validate" && method === "POST") {
        const body = await readJsonBody(request);
        const out = { workspaces: {}, paths: {} };
        if (Array.isArray(body?.workspaces)) {
          await Promise.all(
            body.workspaces.map(async (entry) => {
              const ws = ctx.workspaceRegistry.get(entry.workspaceId);
              if (!ws) {
                out.workspaces[entry.workspaceId] = "missing";
                out.paths[entry.workspaceId] = {};
                return;
              }
              const st = await ws.status();
              out.workspaces[entry.workspaceId] = st;
              const pathMap = {};
              if (st === "ok" && Array.isArray(entry.paths)) {
                await Promise.all(
                  entry.paths.map(async (p) => {
                    pathMap[p.target] = await validateWorkspacePath(ws.path, p.kind, p.target);
                  })
                );
              }
              out.paths[entry.workspaceId] = pathMap;
            })
          );
        }
        sendJson(response, 200, out);
        return;
      }
      if (subpath === "/file-meta" && method === "GET") {
        const workspaceId = url.searchParams.get("workspaceId") ?? "";
        const filePath = url.searchParams.get("path") ?? "";
        const ws = ctx.workspaceRegistry.get(workspaceId);
        if (!ws) {
          sendJson(response, 404, { error: "Workspace not found" });
          return;
        }
        const meta = await readFileMetaAndContent(ws.id, ws.path, filePath);
        sendJson(response, 200, meta);
        return;
      }
      if (subpath === "/file-raw" && method === "GET") {
        const workspaceId = url.searchParams.get("workspaceId") ?? "";
        const filePath = url.searchParams.get("path") ?? "";
        const download = url.searchParams.get("download") === "1";
        const ws = ctx.workspaceRegistry.get(workspaceId);
        if (!ws) {
          sendJson(response, 404, { error: "Workspace not found" });
          return;
        }
        const resolved = await resolveSafePath(ws.path, filePath);
        if (!resolved.ok) {
          sendJson(response, resolved.code === "not-found" ? 404 : 400, { error: resolved.message, code: resolved.code });
          return;
        }
        const st = await stat2(resolved.absPath);
        if (!st.isFile()) {
          sendJson(response, 400, { error: "Not a regular file" });
          return;
        }
        const name2 = posix2.basename(resolved.relPosix);
        const ext = extensionOf(resolved.relPosix);
        const mime = download ? "application/octet-stream" : mimeTypeForExtension(ext);
        await pipeRawFile(resolved.absPath, st.size, mime, download ? name2 : null, response);
        return;
      }
      if (subpath === "/file-office-pdf" && method === "GET") {
        const workspaceId = url.searchParams.get("workspaceId") ?? "";
        const filePath = url.searchParams.get("path") ?? "";
        const ws = ctx.workspaceRegistry.get(workspaceId);
        if (!ws) {
          sendJson(response, 404, { error: "Workspace not found" });
          return;
        }
        const officeKit = ctx.get("officeKit");
        if (!officeKit) {
          sendJson(response, 503, { error: "Office rendering service (officeKit) is unavailable" });
          return;
        }
        const resolved = await resolveSafePath(ws.path, filePath);
        if (!resolved.ok) {
          sendJson(response, resolved.code === "not-found" ? 404 : 400, { error: resolved.message, code: resolved.code });
          return;
        }
        const st = await stat2(resolved.absPath);
        if (!st.isFile()) {
          sendJson(response, 400, { error: "Not a regular file" });
          return;
        }
        const ext = extensionOf(resolved.relPosix);
        if (ext !== "doc" && ext !== "docx" && ext !== "ppt" && ext !== "pptx") {
          sendJson(response, 400, { error: "Unsupported office extension" });
          return;
        }
        const abortController = new AbortController();
        request.on("close", () => abortController.abort());
        const version = `${st.mtimeMs}:${st.size}`;
        const result = await officeKit.convert(
          {
            extension: ext,
            priority: "foreground",
            source: {
              key: OfficeSourceKey(`workbench:${ws.id}:${resolved.relPosix}`),
              version,
              bytes: st.size,
              read: async (signal, maxBytes) => readBoundedFileBytes(resolved.absPath, maxBytes, version, signal)
            }
          },
          abortController.signal
        );
        if (response.headersSent) return;
        response.writeHead(200, {
          "cache-control": "no-store",
          "content-type": "application/pdf",
          "content-length": result.pdf.byteLength,
          "x-content-type-options": "nosniff"
        });
        response.end(Buffer.from(result.pdf));
        return;
      }
      if (subpath === "/file-office-fallback" && method === "GET") {
        const workspaceId = url.searchParams.get("workspaceId") ?? "";
        const filePath = url.searchParams.get("path") ?? "";
        const ws = ctx.workspaceRegistry.get(workspaceId);
        if (!ws) {
          sendJson(response, 404, { error: "Workspace not found" });
          return;
        }
        const resolved = await resolveSafePath(ws.path, filePath);
        if (!resolved.ok) {
          sendJson(response, resolved.code === "not-found" ? 404 : 400, { error: resolved.message, code: resolved.code });
          return;
        }
        const ext = extensionOf(resolved.relPosix);
        if (ext !== "docx" && ext !== "pptx") {
          sendJson(response, 400, { error: "Fallback parser only supports .docx and .pptx" });
          return;
        }
        const parsed = await parseOfficeFallback(resolved.absPath, ext);
        sendJson(response, 200, parsed);
        return;
      }
      sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      const statusCode = typeof error?.statusCode === "number" ? error.statusCode : 500;
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, statusCode, { error: message });
    }
  };
  ctx.effect(
    () => ctx.webServer.register({ kind: "prefix", path: ROUTE_PREFIX, handler }),
    "dsh-workbench: http routes"
  );
}
export {
  apply,
  inject,
  name
};
