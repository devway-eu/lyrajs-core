import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import http from "node:http"
import { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * Multipart uploads: streamed through Busboy with limits checked while reading (413), defaults 50 MB / 20 MB per
 * file / 20 files, per route (upload option) and per request (a function run after authentication, before reading);
 * opt-in disk storage (files[].path, removed at the end of the request, also on error / abort).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let leave: () => void
let createServer: Any
let errors: Any
let uploadDir = ""
const servers: http.Server[] = []

before(async () => {
  leave = enterTmpProject()
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-uploads-"))
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  errors = await import("../src/errors/index.ts")
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) (logger as Any)[level] = () => {}
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  fs.rmSync(uploadDir, { recursive: true, force: true })
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

let handled: Any[] = []
beforeEach(() => {
  handled = []
})

/** The upload as the route sees it (and the temporary files' state at that moment) */
const report = (req: Any, res: Any) => {
  const files = req.multipartData.files.map((f: Any) => ({
    fieldname: f.fieldname,
    name: f.name,
    size: f.size,
    data: f.data ? Buffer.from(f.data).toString("utf8") : undefined,
    path: f.path,
    exists: f.path ? fs.existsSync(f.path) : undefined,
    content: f.path ? fs.readFileSync(f.path, "utf8") : undefined
  }))
  handled.push(files)
  res.status(200).json({ fields: req.multipartData.fields, files })
}

const serve = async (setup: (app: Any) => void) => {
  const app = createServer()
  setup(app)
  const server = http.createServer((req, res) => app.handleRequest(req, res))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  servers.push(server)
  return { app, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

const form = (files: [string, number][], fields: Record<string, string> = {}) => {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.append(key, value)
  files.forEach(([name, size], i) => data.append(`file${i}`, new Blob(["x".repeat(size)]), name))
  return data
}
const post = (url: string, body: FormData, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(5000) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))

describe("memory storage (default): unchanged shape", () => {
  it("fields and files as before (fieldname, name, data, size)", async () => {
    const { url } = await serve((app) => app.post("/up", report))
    const res = await post(`${url}/up`, form([["a.txt", 5]], { title: "Hello" }))
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(res.body.fields, { title: "Hello" })
    assert.strictEqual(res.body.files[0].name, "a.txt")
    assert.strictEqual(res.body.files[0].data, "xxxxx")
    assert.strictEqual(res.body.files[0].size, 5)
  })

  it("multipartParser.parse(req) still answers the parsed data", async () => {
    const { MultipartParser } = await import("../src/server/MultipartParser.ts")
    const { url } = await serve((app) =>
      app.post("/up", async (req: Any, res: Any) => res.status(200).json(await new MultipartParser().parse(req)))
    )
    const res = await post(`${url}/up`, form([["a.txt", 3]], { k: "v" }))
    assert.deepStrictEqual(res.body.fields, { k: "v" })
    assert.strictEqual(res.body.files.length, 1)
  })
})

describe("limits (413 while reading)", () => {
  it("defaults: 20 MB per file", async () => {
    const { url } = await serve((app) => app.post("/up", report))
    assert.strictEqual((await post(`${url}/up`, form([["big.bin", 21 * 1024 * 1024]]))).status, 413)
    assert.deepStrictEqual(handled, [])
  })

  it("settings: upload max size / upload max file size / upload max files", async () => {
    const { url } = await serve((app) => {
      app.setSetting("upload max size", "3kb")
      app.setSetting("upload max file size", "2kb")
      app.setSetting("upload max files", 2)
      app.post("/up", report)
    })
    assert.strictEqual((await post(`${url}/up`, form([["a", 1000], ["b", 1000]]))).status, 200)
    assert.strictEqual((await post(`${url}/up`, form([["a", 2500]]))).status, 413, "one file too big")
    assert.strictEqual((await post(`${url}/up`, form([["a", 1000], ["b", 1000], ["c", 10]]))).status, 413, "too many files")
    assert.strictEqual((await post(`${url}/up`, form([["a", 1900], ["b", 1900]]))).status, 413, "total too big")
  })

  it("per route: the route's upload option", async () => {
    const { url } = await serve((app) => {
      app.post("/small", { upload: { maxFileSize: "1kb" } }, report)
      app.post("/large", { upload: { maxFileSize: "100kb" } }, report)
    })
    assert.strictEqual((await post(`${url}/small`, form([["a", 2000]]))).status, 413)
    assert.strictEqual((await post(`${url}/large`, form([["a", 2000]]))).status, 200)
  })

  it("per request: a function of the request, run after authentication, before reading (e.g. the user's plan)", async () => {
    const plans: Record<string, number | null> = { free: 1024, pro: 1024 * 1024, unlimited: null }
    const { url } = await serve((app) => {
      app.use((req: Any, _res: Any, next: Any) => ((req.user = req.headers["x-plan"] ? { plan: req.headers["x-plan"] } : null), next()), {
        after: "httpRequestMiddleware"
      })
      app.post(
        "/up",
        {
          upload: (req: Any) => {
            if (!req.user) throw new errors.UnauthorizedException("Sign in to upload")
            return { maxFileSize: plans[req.user.plan] }
          }
        },
        report
      )
    })
    assert.strictEqual((await post(`${url}/up`, form([["a", 2000]]), { "x-plan": "free" })).status, 413)
    assert.strictEqual((await post(`${url}/up`, form([["a", 2000]]), { "x-plan": "pro" })).status, 200)
    assert.strictEqual((await post(`${url}/up`, form([["a", 21 * 1024 * 1024]]), { "x-plan": "unlimited" })).status, 200) // null: no limit
    assert.strictEqual((await post(`${url}/up`, form([["a", 10]]))).status, 401) // refused before reading
  })

  it("the decorator route option works the same way", async () => {
    const { Post, Route } = await import("../src/server/decorators/index.ts")
    const { Controller } = await import("../src/server/Controller.ts")
    class UploadController extends Controller {
      async send() {
        return report(this.req, this.res)
      }
    }
    Post({ path: "/send", upload: { maxFiles: 1 } } as Any)(UploadController.prototype, "send", Object.getOwnPropertyDescriptor(UploadController.prototype, "send")!)
    Route({ path: "/decorated" })(UploadController)
    const { url } = await serve((app) => app.registerController(UploadController))
    assert.strictEqual((await post(`${url}/decorated/send`, form([["a", 10]]))).status, 200)
    assert.strictEqual((await post(`${url}/decorated/send`, form([["a", 10], ["b", 10]]))).status, 413)
  })

  it("a 413 stops reading: the answer comes before the client has sent its upload", async () => {
    const { url } = await serve((app) => {
      app.setSetting("upload max file size", "1kb")
      app.post("/up", report)
    })
    const { port } = new URL(url)
    const total = 30 * 1024 * 1024
    const result = await new Promise<{ status: number; sentWhenAnswered: number }>((resolve, reject) => {
      const boundary = "----lyra"
      let sent = 0
      const req = http.request(
        { host: "127.0.0.1", port, path: "/up", method: "POST", headers: { "content-type": `multipart/form-data; boundary=${boundary}` } },
        (res) => resolve({ status: res.statusCode ?? 0, sentWhenAnswered: sent })
      )
      req.on("error", () => {}) // the server closes the connection once it answered
      req.write(`--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="huge.bin"\r\n\r\n`)
      const chunk = Buffer.alloc(64 * 1024, 120)
      const pump = () => {
        while (sent < total) {
          sent += chunk.length
          if (!req.write(chunk)) return req.once("drain", pump)
        }
        req.end()
      }
      pump()
      setTimeout(() => reject(new Error("no answer")), 8000).unref()
    })
    assert.strictEqual(result.status, 413)
    assert.ok(result.sentWhenAnswered < total / 2, `answered after ${result.sentWhenAnswered} of ${total} bytes`)
  })
})

describe("disk storage (opt-in): files[].path, removed at the end of the request", () => {
  const diskApp = () =>
    serve((app) => {
      app.setSetting("upload dir", uploadDir)
      app.post("/disk", { upload: { storage: "disk", maxFileSize: "50kb" } }, report)
      app.post("/disk-fail", { upload: { storage: "disk" } }, (req: Any) => {
        handled.push(req.multipartData.files.map((f: Any) => f.path))
        throw new errors.HttpException("failed after upload", 500)
      })
    })

  it("the route sees files[].path (no data); the file is removed once the response finished", async () => {
    const { url } = await diskApp()
    const res = await post(`${url}/disk`, form([["doc.pdf", 4000]]))
    assert.strictEqual(res.status, 200)
    const file = res.body.files[0]
    assert.strictEqual(file.data, undefined)
    assert.strictEqual(file.exists, true)
    assert.strictEqual(file.content.length, 4000)
    assert.ok(file.path.startsWith(uploadDir), file.path)
    await new Promise((r) => setTimeout(r, 100))
    assert.strictEqual(fs.existsSync(file.path), false)
  })

  it("removed when the route throws", async () => {
    const { url } = await diskApp()
    assert.strictEqual((await post(`${url}/disk-fail`, form([["a", 100]]))).status, 500)
    await new Promise((r) => setTimeout(r, 100))
    for (const p of handled[0]) assert.strictEqual(fs.existsSync(p), false)
  })

  it("over the limit while writing: 413 and no file left", async () => {
    const { url } = await diskApp()
    assert.strictEqual((await post(`${url}/disk`, form([["big", 200 * 1024]]))).status, 413)
    await new Promise((r) => setTimeout(r, 100))
    assert.deepStrictEqual(fs.readdirSync(uploadDir), [])
  })

  it("a client abort mid-upload leaves no file", async () => {
    const { url } = await diskApp()
    const { port } = new URL(url)
    await new Promise<void>((resolve) => {
      const boundary = "----lyra"
      const req = http.request({ host: "127.0.0.1", port, path: "/disk", method: "POST", headers: { "content-type": `multipart/form-data; boundary=${boundary}` } })
      req.on("error", () => resolve())
      req.write(`--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="a.bin"\r\n\r\n`)
      req.write("x".repeat(10000))
      setTimeout(() => {
        req.destroy()
        resolve()
      }, 100)
    })
    await new Promise((r) => setTimeout(r, 300))
    assert.deepStrictEqual(fs.readdirSync(uploadDir), [])
  })
})
