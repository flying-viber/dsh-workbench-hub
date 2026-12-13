// src/host/index.ts
import { stat as stat2 } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute as isAbsolute2, posix as posix2, relative as relative2, resolve as resolve2, sep as sep2 } from "node:path";
import { defineDomain } from "@deepseek-ai/dsh-storage-domain";
import { OfficeSourceKey } from "@deepseek-ai/dsh-office-kit";
import { defineTool } from "@deepseek-ai/dsh-tools";

// src/shared/types.ts
var WORKBENCH_ICON_IDS = [
  "workbench",
  "database",
  "video",
  "code",
  "chart",
  "folder",
  "sparkles",
  "book",
  "rocket",
  "briefcase",
  "shield",
  "globe"
];
var DEFAULT_WORKBENCH_ID = "workbench-default";
var DEFAULT_WORKBENCH_CONFIG = {
  version: 2,
  workbenches: [
    {
      id: DEFAULT_WORKBENCH_ID,
      name: "\u5DE5\u4F5C\u53F0",
      icon: "workbench",
      showSchedule: false,
      workspaces: []
    }
  ],
  todos: {},
  officeEngine: "builtin"
};
function makeTodoKey(workspaceId, relPosixPath) {
  return `${workspaceId}::${relPosixPath}`;
}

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
var ICON_ID_SET = new Set(WORKBENCH_ICON_IDS);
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
var workbenchProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  icon: z.string().optional(),
  showSchedule: z.boolean(),
  workspaces: z.array(workbenchWorkspaceSchema)
});
var workbenchTodoEntrySchema = z.object({
  workspaceId: z.string().min(1),
  path: z.string().min(1),
  count: z.number().int().min(0),
  note: z.string().optional(),
  updatedAt: z.number(),
  updatedBy: z.enum(["llm", "user"]).optional()
});
var workbenchConfigV1Schema = z.object({
  version: z.literal(1),
  showSchedule: z.boolean(),
  workspaces: z.array(workbenchWorkspaceSchema)
});
var workbenchConfigV2Schema = z.object({
  version: z.literal(2),
  workbenches: z.array(workbenchProfileSchema),
  todos: z.record(z.string(), workbenchTodoEntrySchema).optional(),
  officeEngine: z.enum(["builtin", "fast-office"]).optional()
});
var workbenchStorageSchema = z.union([workbenchConfigV2Schema, workbenchConfigV1Schema]);
var workbenchDomainSpec = defineDomain({
  name: "dsh_workbench",
  version: 2,
  compatibleVersions: [1],
  global: {
    schema: workbenchStorageSchema,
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
function sanitizeWorkspaces(input) {
  const seenWorkspaces = /* @__PURE__ */ new Set();
  const workspaces = [];
  for (const ws of input) {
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
  return workspaces;
}
function sanitizeIcon(icon) {
  if (icon && ICON_ID_SET.has(icon)) return icon;
  return "workbench";
}
function sanitizeTodos(input) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  for (const entry of Object.values(input)) {
    if (!entry || typeof entry !== "object") continue;
    const workspaceId = String(entry.workspaceId ?? "").trim();
    const normPath = normalizeRelPosix(entry.path);
    const count = Math.floor(Number(entry.count));
    if (!workspaceId || !normPath || !Number.isFinite(count) || count <= 0) continue;
    const key = makeTodoKey(workspaceId, normPath);
    const note = typeof entry.note === "string" && entry.note.trim() ? entry.note.trim().slice(0, 500) : void 0;
    out[key] = {
      workspaceId,
      path: normPath,
      count,
      ...note ? { note } : {},
      updatedAt: typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
      ...entry.updatedBy === "llm" || entry.updatedBy === "user" ? { updatedBy: entry.updatedBy } : {}
    };
  }
  return out;
}
function sanitizeOfficeEngine(engine, fallback) {
  if (engine === "fast-office" || engine === "builtin") return engine;
  return fallback === "fast-office" ? "fast-office" : "builtin";
}
function normalizeStoredConfig(raw, fallbackTodos, fallbackOfficeEngine) {
  if (raw.version === 1) {
    return {
      version: 2,
      workbenches: [
        {
          id: DEFAULT_WORKBENCH_ID,
          name: "\u5DE5\u4F5C\u53F0",
          icon: "workbench",
          showSchedule: Boolean(raw.showSchedule),
          workspaces: sanitizeWorkspaces(raw.workspaces)
        }
      ],
      todos: sanitizeTodos(fallbackTodos),
      officeEngine: sanitizeOfficeEngine(void 0, fallbackOfficeEngine)
    };
  }
  const seenIds = /* @__PURE__ */ new Set();
  const workbenches = [];
  for (const wb of raw.workbenches) {
    const id = wb.id.trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const trimmedName = wb.name.trim() || "\u672A\u547D\u540D\u5DE5\u4F5C\u53F0";
    workbenches.push({
      id,
      name: trimmedName.slice(0, 40),
      icon: sanitizeIcon(wb.icon),
      showSchedule: Boolean(wb.showSchedule),
      workspaces: sanitizeWorkspaces(wb.workspaces)
    });
  }
  return {
    version: 2,
    workbenches,
    todos: sanitizeTodos(raw.todos !== void 0 ? raw.todos : fallbackTodos),
    officeEngine: sanitizeOfficeEngine(raw.officeEngine, fallbackOfficeEngine)
  };
}
function normalizePathForCompare(p) {
  const resolved = resolve2(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}
function resolveTodoTarget(workspaces, input) {
  const rawFilePath = typeof input.filePath === "string" ? input.filePath.trim() : "";
  const rawWorkspaceId = typeof input.workspaceId === "string" ? input.workspaceId.trim() : "";
  const rawRelPath = typeof input.path === "string" ? input.path.trim() : "";
  if (rawWorkspaceId && rawRelPath) {
    const ws = workspaces.find((w) => w.id === rawWorkspaceId);
    if (!ws) {
      return { ok: false, error: `Workspace not found: ${rawWorkspaceId}` };
    }
    const norm = normalizeRelPosix(rawRelPath);
    if (!norm) {
      return { ok: false, error: `Invalid or hidden relative path: ${rawRelPath}` };
    }
    return { ok: true, workspaceId: ws.id, path: norm };
  }
  if (rawFilePath) {
    if (!isAbsolute2(rawFilePath)) {
      if (rawWorkspaceId) {
        const ws = workspaces.find((w) => w.id === rawWorkspaceId);
        if (!ws) return { ok: false, error: `Workspace not found: ${rawWorkspaceId}` };
        const norm = normalizeRelPosix(rawFilePath);
        if (!norm) return { ok: false, error: `Invalid or hidden relative path: ${rawFilePath}` };
        return { ok: true, workspaceId: ws.id, path: norm };
      }
      return { ok: false, error: "filePath must be an absolute path (or provide workspaceId + path)" };
    }
    const targetNorm = normalizePathForCompare(rawFilePath);
    let bestMatch = null;
    for (const ws of workspaces) {
      if (!ws.path) continue;
      const wsRootNorm = normalizePathForCompare(ws.path);
      const rootPrefix = wsRootNorm.endsWith(sep2) ? wsRootNorm : wsRootNorm + sep2;
      if (targetNorm.startsWith(rootPrefix)) {
        const relOs = relative2(resolve2(ws.path), resolve2(rawFilePath));
        const relPosix = normalizeRelPosix(relOs);
        if (relPosix && (!bestMatch || wsRootNorm.length > bestMatch.rootLen)) {
          bestMatch = { ws, rootLen: wsRootNorm.length, relPosix };
        }
      }
    }
    if (!bestMatch) {
      return {
        ok: false,
        error: `No registered workspace contains path: ${rawFilePath}. Please provide workspaceId and relative path.`
      };
    }
    return { ok: true, workspaceId: bestMatch.ws.id, path: bestMatch.relPosix };
  }
  return { ok: false, error: "Provide either absolute filePath, or both workspaceId and path" };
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
  let writeChain = Promise.resolve();
  function runExclusive(fn) {
    const next = writeChain.then(fn, fn);
    writeChain = next.then(() => void 0, () => void 0);
    return next;
  }
  const sseClients = /* @__PURE__ */ new Set();
  const broadcastUpdate = (type) => {
    const payload = `event: update
data: ${JSON.stringify({ type, ts: Date.now() })}

`;
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };
  const keepaliveTimer = setInterval(() => {
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(": ping\n\n");
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25e3);
  ctx.effect(() => () => {
    clearInterval(keepaliveTimer);
    for (const res of [...sseClients]) {
      try {
        res.end();
      } catch {
      }
    }
    sseClients.clear();
  }, "dsh-workbench: sse lifetime");
  const readCurrentConfig = async () => {
    const domain = await domainPromise;
    return normalizeStoredConfig(domain.global.get());
  };
  const applyTodoMutations = async (mutations, defaultUpdatedBy) => {
    const allWorkspaces = ctx.workspaceRegistry.list();
    const resolvedItems = [];
    for (const m of mutations) {
      const target = resolveTodoTarget(allWorkspaces, m);
      if (!target.ok) {
        throw Object.assign(new Error(target.error), { statusCode: 400 });
      }
      const rawCount = Number(m.count);
      if (!Number.isFinite(rawCount) || rawCount < 0) {
        throw Object.assign(new Error("count must be a non-negative integer"), { statusCode: 400 });
      }
      const count = Math.floor(rawCount);
      const note = typeof m.note === "string" && m.note.trim() ? m.note.trim().slice(0, 500) : void 0;
      resolvedItems.push({
        workspaceId: target.workspaceId,
        path: target.path,
        count,
        note,
        updatedBy: m.updatedBy ?? defaultUpdatedBy
      });
    }
    return runExclusive(async () => {
      const domain = await domainPromise;
      const current = normalizeStoredConfig(domain.global.get());
      const nextTodos = { ...current.todos };
      const updated = [];
      for (const item of resolvedItems) {
        const key = makeTodoKey(item.workspaceId, item.path);
        if (item.count <= 0) {
          delete nextTodos[key];
          updated.push({ workspaceId: item.workspaceId, path: item.path, count: 0, cleared: true });
        } else {
          nextTodos[key] = {
            workspaceId: item.workspaceId,
            path: item.path,
            count: item.count,
            ...item.note ? { note: item.note } : {},
            updatedAt: Date.now(),
            updatedBy: item.updatedBy
          };
          updated.push({
            workspaceId: item.workspaceId,
            path: item.path,
            count: item.count,
            ...item.note ? { note: item.note } : {},
            cleared: false
          });
        }
      }
      const nextConfig = {
        ...current,
        todos: nextTodos
      };
      await domain.global.set(nextConfig);
      broadcastUpdate("todos");
      return { updated, todos: nextTodos };
    });
  };
  ctx.inject(["tools"], (scoped) => {
    const toolsService = scoped.get("tools");
    if (typeof toolsService?.register !== "function" || typeof defineTool !== "function") return;
    const setTodoTool = defineTool({
      name: "workbench_set_todo",
      description: "Set or clear the pending todo item count (and optional brief note) for a file or folder displayed in the user Workbench directory tree. Use this after analyzing tasks (e.g., an Excel sheet or checklist) to highlight remaining unfinished items. Pass count = 0 to clear the todo badge. Accepts either an absolute filePath (automatically matched to its workspace) or workspaceId + relative path.",
      parameters: {
        filePath: {
          type: "string",
          description: "Absolute path to the file or folder on disk (automatically matched against registered workspaces)."
        },
        workspaceId: {
          type: "string",
          description: "Workspace ID (optional when filePath is an absolute path inside a workspace)."
        },
        path: {
          type: "string",
          description: "Relative POSIX path within the workspace (used together with workspaceId)."
        },
        count: {
          type: "number",
          required: true,
          description: "Number of pending todo items (non-negative integer; pass 0 to clear)."
        },
        note: {
          type: "string",
          description: 'Optional concise summary shown when hovering the badge (e.g., "\u517110\u9879\u4EFB\u52A1\uFF0C\u5DF2\u5B8C\u62105\u9879\uFF0C\u5269\u4F595\u9879\u5F85\u5904\u7406").'
        }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: true
        },
        render: (_args, value) => [
          {
            type: "text",
            text: value.cleared ? `Cleared workbench todo badge for ${value.path} (workspace: ${value.workspaceId}).` : `Set workbench todo count for ${value.path} (workspace: ${value.workspaceId}) to ${value.count}${value.note ? ` (${value.note})` : ""}.`
          }
        ]
      },
      async execute(args) {
        const res = await applyTodoMutations(
          [
            {
              filePath: args.filePath,
              workspaceId: args.workspaceId,
              path: args.path,
              count: args.count,
              note: args.note,
              updatedBy: "llm"
            }
          ],
          "llm"
        );
        return res.updated[0];
      }
    });
    const getTodosTool = defineTool({
      name: "workbench_get_todos",
      description: "List pending todo counts currently set on files and folders in the Workbench. Optionally filter by workspaceId or absolute filePath.",
      parameters: {
        workspaceId: {
          type: "string",
          description: "Optional workspace ID to filter todos."
        },
        filePath: {
          type: "string",
          description: "Optional absolute path of a specific file or folder to inspect."
        }
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: true
        },
        render: (_args, value) => [
          {
            type: "text",
            text: value.items.length === 0 ? "No pending workbench todos found." : `Found ${value.totalItems} item(s) with ${value.totalCount} total pending todo(s):
` + value.items.map((i) => `- [${i.workspaceId}] ${i.path}: ${i.count}${i.note ? ` (${i.note})` : ""}`).join("\n")
          }
        ]
      },
      async execute(args) {
        const cfg = await readCurrentConfig();
        let items = Object.values(cfg.todos);
        if (args.filePath) {
          const allWorkspaces = ctx.workspaceRegistry.list();
          const resolved = resolveTodoTarget(allWorkspaces, { filePath: args.filePath, workspaceId: args.workspaceId });
          if (resolved.ok) {
            items = items.filter(
              (i) => i.workspaceId === resolved.workspaceId && (i.path === resolved.path || i.path.startsWith(`${resolved.path}/`))
            );
          } else {
            items = [];
          }
        } else if (args.workspaceId) {
          items = items.filter((i) => i.workspaceId === args.workspaceId);
        }
        items.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
        const totalCount = items.reduce((acc, i) => acc + i.count, 0);
        return {
          totalItems: items.length,
          totalCount,
          items
        };
      }
    });
    scoped.effect(() => toolsService.register(setTodoTool), "dsh-workbench: tool workbench_set_todo");
    scoped.effect(() => toolsService.register(getTodosTool), "dsh-workbench: tool workbench_get_todos");
    console.log("[dsh-workbench] Registered 2 LLM tools: workbench_set_todo, workbench_get_todos");
  });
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
      if (subpath === "/events" && method === "GET") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no"
        });
        response.write(": connected\n\n");
        sseClients.add(response);
        request.on("close", () => {
          sseClients.delete(response);
        });
        return;
      }
      if (subpath === "/config") {
        if (method === "GET") {
          const cfg = await readCurrentConfig();
          sendJson(response, 200, cfg);
          return;
        }
        if (method === "PUT" || method === "POST") {
          const body = await readJsonBody(request);
          const parsed = workbenchStorageSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(response, 400, { error: "Invalid workbench config", issues: parsed.error.issues });
            return;
          }
          const saved = await runExclusive(async () => {
            const domain = await domainPromise;
            const current = normalizeStoredConfig(domain.global.get());
            const sanitized = normalizeStoredConfig(parsed.data, current.todos, current.officeEngine);
            await domain.global.set(sanitized);
            broadcastUpdate("config");
            return sanitized;
          });
          sendJson(response, 200, saved);
          return;
        }
        sendJson(response, 405, { error: "Method not allowed" });
        return;
      }
      if (subpath === "/todos") {
        if (method === "GET") {
          const cfg = await readCurrentConfig();
          const workspaceId = url.searchParams.get("workspaceId")?.trim() || "";
          const relPath = url.searchParams.get("path")?.trim() || "";
          let items = Object.values(cfg.todos);
          if (workspaceId) items = items.filter((i) => i.workspaceId === workspaceId);
          if (relPath) {
            const norm = normalizeRelPosix(relPath);
            if (norm) {
              items = items.filter((i) => i.path === norm || i.path.startsWith(`${norm}/`));
            }
          }
          const filteredMap = {};
          for (const item of items) {
            filteredMap[makeTodoKey(item.workspaceId, item.path)] = item;
          }
          sendJson(response, 200, { todos: filteredMap, items });
          return;
        }
        if (method === "PUT" || method === "POST") {
          const body = await readJsonBody(request);
          const list = Array.isArray(body.items) ? body.items : [body];
          if (list.length === 0) {
            sendJson(response, 400, { error: "No todo items provided" });
            return;
          }
          const result = await applyTodoMutations(list, "llm");
          sendJson(response, 200, { ok: true, ...result });
          return;
        }
        if (method === "DELETE") {
          const qsWs = url.searchParams.get("workspaceId") ?? void 0;
          const qsPath = url.searchParams.get("path") ?? void 0;
          const qsFilePath = url.searchParams.get("filePath") ?? void 0;
          const body = qsWs || qsPath || qsFilePath ? {} : await readJsonBody(request);
          const result = await applyTodoMutations(
            [
              {
                workspaceId: qsWs ?? body.workspaceId,
                path: qsPath ?? body.path,
                filePath: qsFilePath ?? body.filePath,
                count: 0
              }
            ],
            "user"
          );
          sendJson(response, 200, { ok: true, ...result });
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
