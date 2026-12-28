import Busboy from "busboy"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { HttpException, PayloadTooLargeException } from "@/core/errors"

import type { MultipartUploadOptions } from "../serverTypes"

/** Defaults when neither the settings nor the route say otherwise */
const DEFAULTS = { maxSize: "50mb", maxFileSize: "20mb", maxFiles: 20, maxFields: 1000, maxFieldSize: "1mb" }

/** After a refusal: bytes still read (and discarded) so the client sees the answer, and for how long at most */
const DRAIN_LIMIT = 1024 * 1024
const DRAIN_TIMEOUT = 5000

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }

/** Bytes from a number or "20mb"; null / undefined: no limit (Infinity) */
const toBytes = (value: number | string | null | undefined): number => {
  if (value === null || value === undefined) return Infinity
  if (typeof value === "number") return value
  const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]*)$/)
  if (!match) throw new Error(`Invalid size ${JSON.stringify(value)} (e.g. 20mb)`)
  return Math.floor(parseFloat(match[1]) * (UNITS[match[2] || "b"] ?? 1))
}
const toCount = (value: number | null | undefined): number => (value === null || value === undefined ? Infinity : value)

type Limits = { maxSize: number; maxFileSize: number; maxFiles: number; maxFields: number; maxFieldSize: number; storage: "memory" | "disk" }

/** Settings, then the route's upload option (an object, or a function of the request) */
async function resolveLimits(req: any): Promise<Limits> {
  const server = req._server
  const setting = (key: string, fallback: unknown) => {
    const value = server?.getSetting?.(key)
    return value === undefined ? fallback : value
  }
  const base: MultipartUploadOptions = {
    maxSize: setting("upload max size", DEFAULTS.maxSize) as string,
    maxFileSize: setting("upload max file size", DEFAULTS.maxFileSize) as string,
    maxFiles: setting("upload max files", DEFAULTS.maxFiles) as number,
    maxFields: DEFAULTS.maxFields,
    maxFieldSize: DEFAULTS.maxFieldSize,
    storage: "memory"
  }
  const routeOption = req._lyraRoute?.upload
  const own: MultipartUploadOptions = typeof routeOption === "function" ? (await routeOption(req)) ?? {} : routeOption ?? {}
  const merged: MultipartUploadOptions = { ...base }
  for (const [key, value] of Object.entries(own)) {
    if (value !== undefined) (merged as any)[key] = value
  }
  return {
    maxSize: toBytes(merged.maxSize),
    maxFileSize: toBytes(merged.maxFileSize),
    maxFiles: toCount(merged.maxFiles),
    maxFields: toCount(merged.maxFields),
    maxFieldSize: toBytes(merged.maxFieldSize),
    storage: merged.storage === "disk" ? "disk" : "memory"
  }
}

/**
 * Multipart middleware (global, after authentication): streams the request through Busboy, with the limits checked
 * while reading (413, reading stopped). Limits come from the settings ("upload max size", "upload max file size",
 * "upload max files") and the route's upload option, which may be a function of the request (e.g. the user's plan).
 * Files are kept in memory (files[].data) or, with storage "disk", written to temporary files (files[].path) removed
 * when the response finishes or the request fails / is aborted. Sets req.multipartData = { fields, files }.
 */
export const multipartMiddleware = async (req: any, res: any, next: (error?: unknown) => void) => {
  const contentType = req.headers["content-type"] || ""

  // Initialize multipartData with defaults for non-multipart requests
  if (!contentType.includes("multipart/form-data")) {
    req.multipartData = { fields: {}, files: [] }
    return next()
  }

  let limits: Limits
  try {
    limits = await resolveLimits(req)
  } catch (error) {
    return next(error) // e.g. 401 from the route's function: refused before reading
  }

  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > limits.maxSize) {
    return next(new PayloadTooLargeException("Upload too large"))
  }

  // Temporary files of this request: removed once the response is done (sent, failed or aborted)
  const temporaryFiles: string[] = []
  const removeTemporaryFiles = () => {
    for (const file of temporaryFiles.splice(0)) fs.rm(file, { force: true }, () => {})
  }
  res.once("close", removeTemporaryFiles)

  return new Promise<void>((resolve) => {
    const fields: Record<string, string> = {}
    const files: any[] = []
    const writes: Promise<void>[] = []
    let failed = false
    let busboy: ReturnType<typeof Busboy>

    const fail = (error: unknown) => {
      if (failed) return
      failed = true
      req.unpipe?.(busboy)
      removeTemporaryFiles()
      // Stop keeping the data. The rest is read and discarded, so a client still sending sees the answer, up to
      // DRAIN_LIMIT more bytes or DRAIN_TIMEOUT ms: then the connection is closed (a hostile client could send forever)
      let drained = 0
      req.on("data", (chunk: Buffer) => {
        drained += chunk.length
        if (drained > DRAIN_LIMIT) req.destroy()
      })
      setTimeout(() => req.destroy(), DRAIN_TIMEOUT).unref()
      req.resume()
      next(error)
      resolve()
    }

    try {
      busboy = Busboy({
        headers: req.headers,
        limits: {
          fileSize: Number.isFinite(limits.maxFileSize) ? limits.maxFileSize : undefined,
          files: Number.isFinite(limits.maxFiles) ? limits.maxFiles : undefined,
          fields: Number.isFinite(limits.maxFields) ? limits.maxFields : undefined,
          fieldSize: Number.isFinite(limits.maxFieldSize) ? limits.maxFieldSize : undefined
        }
      })
    } catch (error) {
      return fail(new HttpException("Invalid multipart request", 400, error as Error))
    }

    let received = 0
    req.on("data", (chunk: Buffer) => {
      received += chunk.length
      if (received > limits.maxSize) fail(new PayloadTooLargeException("Upload too large"))
    })

    busboy.on("file", (fieldname, file, info) => {
      const { filename, mimeType } = info
      file.on("limit", () => fail(new PayloadTooLargeException(`File too large: ${filename}`)))

      if (limits.storage === "disk") {
        const uploadDir = req._server?.getSetting?.("upload dir") || os.tmpdir()
        const filePath = path.join(uploadDir, `lyra-upload-${randomUUID()}`)
        temporaryFiles.push(filePath)
        const entry: any = { fieldname, name: filename, path: filePath, mimetype: mimeType, size: 0 }
        files.push(entry)
        const out = fs.createWriteStream(filePath)
        file.on("data", (chunk: Buffer) => (entry.size += chunk.length))
        writes.push(
          new Promise<void>((done, reject) => {
            out.on("finish", () => done())
            out.on("error", reject)
            file.pipe(out)
          })
        )
      } else {
        const chunks: Buffer[] = []
        file.on("data", (chunk: Buffer) => chunks.push(chunk))
        file.on("end", () => {
          const data = Buffer.concat(chunks)
          files.push({ fieldname, name: filename, data, mimetype: mimeType, size: data.length })
        })
      }
    })

    busboy.on("field", (fieldname, value, info) => {
      if (info?.valueTruncated) return fail(new PayloadTooLargeException(`Field too large: ${fieldname}`))
      fields[fieldname] = value
    })
    busboy.on("filesLimit", () => fail(new PayloadTooLargeException("Too many files")))
    busboy.on("fieldsLimit", () => fail(new PayloadTooLargeException("Too many fields")))
    busboy.on("error", (error: unknown) => fail(new HttpException("Invalid multipart request", 400, error as Error)))

    busboy.on("finish", () => {
      if (failed) return
      Promise.all(writes).then(
        () => {
          if (failed) return
          req.multipartData = { fields, files }
          next()
          resolve()
        },
        (error) => fail(error)
      )
    })

    req.on("aborted", () => {
      failed = true
      removeTemporaryFiles()
      resolve()
    })

    req.pipe(busboy)
  })
}
