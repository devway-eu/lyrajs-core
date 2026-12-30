import fs from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

import { ForbiddenException, NotFoundException } from "@/core/errors"

import { Request, Response } from "./serverTypes"

/** Content types by extension (static files, sendFile) */
export const MIME_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".md": "text/markdown",
  ".xml": "application/xml",
  ".zip": "application/zip",
  ".epub": "application/epub+zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
}

/** Options shared by res.stream() and res.sendFile() */
export interface FileResponseOptions {
  /** Content-Type (default: from the file's extension for sendFile, application/octet-stream for stream) */
  contentType?: string
  /** File name for Content-Disposition (non-ASCII names encoded, RFC 6266) */
  filename?: string
  /** Content-Disposition inline (shown in the browser) instead of attachment (downloaded) */
  inline?: boolean
  /**
   * Seconds a cache may keep the answer. Default Cache-Control: "private, no-cache" (every use revalidated, never
   * stored by a shared cache: a CDN could otherwise serve one user's file to another)
   */
  maxAge?: number
  /** Allow shared caches (CDNs) to store it: only for files that are the same for everyone */
  public?: boolean
  /**
   * The whole Cache-Control header, e.g. "private, no-store" for a user's private file (no copy kept by the browser,
   * e.g. on a shared computer). When given, maxAge and public don't change the header.
   */
  cacheControl?: string
}

export interface StreamOptions extends FileResponseOptions {
  /** Content-Length, when known */
  contentLength?: number
}

export interface SendFileOptions extends FileResponseOptions {
  /** Directory the path is resolved in; a path leading outside it is refused (403) */
  root?: string
}

/** Content-Disposition with an ASCII fallback and the UTF-8 name (RFC 6266 / 5987) */
export function contentDisposition(filename: string, inline = false): string {
  const fallback = filename.replace(/[^\x20-\x7e]/g, "?").replace(/["\\]/g, "_")
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

const cacheControl = (options: FileResponseOptions) => {
  if (options.cacheControl !== undefined) {
    if (typeof options.cacheControl !== "string" || options.cacheControl.trim() === "") {
      throw new Error(`cacheControl must be a non-empty string (got ${JSON.stringify(options.cacheControl)})`)
    }
    return options.cacheControl
  }
  const scope = options.public ? "public" : "private"
  return options.maxAge !== undefined ? `${scope}, max-age=${Math.max(0, Math.floor(options.maxAge))}` : `${scope}, no-cache`
}

const setCommonHeaders = (res: Response, options: FileResponseOptions, defaultType: string) => {
  res.setHeader("Content-Type", options.contentType ?? defaultType)
  res.setHeader("Cache-Control", cacheControl(options))
  if (options.filename) res.setHeader("Content-Disposition", contentDisposition(options.filename, options.inline))
}

/**
 * Pipes a readable into the response and resolves when it finished. A stream error before anything was sent rejects
 * (the error handler answers); after the headers were sent, the connection is destroyed, so the client never takes
 * a truncated body as complete.
 */
async function pipeInto(res: Response, readable: Readable): Promise<void> {
  ;(res as any)._responseSent = true
  try {
    await pipeline(readable, res)
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error as Error)
      return
    }
    ;(res as any)._responseSent = false
    throw error
  }
}

/**
 * res.stream(readable, options): sends a stream, resolves when the response finished
 */
export async function streamResponse(res: Response, readable: Readable, options: StreamOptions = {}): Promise<void> {
  if (!res.headersSent) {
    setCommonHeaders(res, options, "application/octet-stream")
    if (options.contentLength !== undefined) res.setHeader("Content-Length", String(options.contentLength))
  }
  await pipeInto(res, readable)
}

/** A single byte range of a file, null when absent / several ranges / not bytes, "invalid" when unsatisfiable */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null
  const match = header.match(/^bytes=(\d*)-(\d*)$/)
  if (!match) return null // several ranges, other units: the whole file
  const [, from, to] = match
  if (from === "" && to === "") return null
  let start: number
  let end: number
  if (from === "") {
    const suffix = Number(to)
    if (suffix === 0) return "invalid"
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(from)
    end = to === "" ? size - 1 : Math.min(Number(to), size - 1)
  }
  if (start >= size || start > end) return "invalid"
  return { start, end }
}

/**
 * res.sendFile(path, options): sends a file (Content-Type from the extension, Content-Length, Last-Modified,
 * Accept-Ranges, private caching by default), with a single byte range (206 / 416, If-Range) and If-Modified-Since
 * (304). Resolves when the response finished.
 * @throws {ForbiddenException} - A path outside `root`
 * @throws {NotFoundException} - No such file
 */
export async function sendFile(req: Request, res: Response, filePath: string, options: SendFileOptions = {}): Promise<void> {
  let fullPath: string
  if (options.root !== undefined) {
    const root = path.resolve(options.root)
    fullPath = path.resolve(root, filePath)
    if (fullPath !== root && !fullPath.startsWith(root + path.sep)) throw new ForbiddenException("Path outside the allowed folder")
  } else {
    fullPath = path.resolve(filePath)
  }

  let stats: fs.Stats
  try {
    stats = await fs.promises.stat(fullPath)
  } catch {
    throw new NotFoundException("File")
  }
  if (!stats.isFile()) throw new NotFoundException("File")

  const size = stats.size
  const lastModified = new Date(Math.floor(stats.mtimeMs / 1000) * 1000).toUTCString()
  const type = MIME_TYPES[path.extname(fullPath).toLowerCase()] ?? "application/octet-stream"

  setCommonHeaders(res, options, type)
  res.setHeader("Last-Modified", lastModified)
  res.setHeader("Accept-Ranges", "bytes")

  // If-Modified-Since: not modified since → 304, no body
  const ifModifiedSince = req.headers["if-modified-since"]
  if (typeof ifModifiedSince === "string" && (req.method === "GET" || req.method === "HEAD")) {
    const since = Date.parse(ifModifiedSince)
    if (!Number.isNaN(since) && Math.floor(stats.mtimeMs / 1000) * 1000 <= since) {
      res.statusCode = 304
      res.removeHeader("Content-Type")
      res.end()
      return
    }
  }

  // A range, only while the file is the version the client has (If-Range): never mix two versions
  let range = parseRange(typeof req.headers.range === "string" ? req.headers.range : undefined, size)
  const ifRange = req.headers["if-range"]
  if (range && typeof ifRange === "string" && Date.parse(ifRange) !== Date.parse(lastModified)) range = null

  if (range === "invalid") {
    res.statusCode = 416
    res.setHeader("Content-Range", `bytes */${size}`)
    res.removeHeader("Content-Type")
    res.end()
    return
  }

  if (range) {
    res.statusCode = 206
    res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`)
    res.setHeader("Content-Length", String(range.end - range.start + 1))
  } else {
    res.setHeader("Content-Length", String(size))
  }

  if (req.method === "HEAD") {
    res.end()
    return
  }
  const readable = range ? fs.createReadStream(fullPath, { start: range.start, end: range.end }) : fs.createReadStream(fullPath)
  await pipeInto(res, readable)
}
