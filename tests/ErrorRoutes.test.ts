import "reflect-metadata"

import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import http from "node:http"
import { AddressInfo } from "node:net"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * I15: the error handler forwards a thrown 400 / 401 / 403 / 404 / 409 / 422 / 500 to the app's /error/<code> route
 * with the error in req.error (its message and status kept), so `throw new HttpException("File size exceeds…", 403)`
 * no longer reaches the client as the route's fixed text. The template's ErrorController answers the thrown message
 * (4xx) and keeps a fixed text for 500.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const coreRoot = path.resolve(import.meta.dirname, "..")
const templateSrc = path.resolve(coreRoot, "..", "lyrajs-template", "template", "src")
let leave: () => void
let createServer: Any
let errors: Any
const servers: http.Server[] = []

before(async () => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  errors = await import("../src/errors/index.ts")
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) (logger as Any)[level] = () => {}
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

const listen = async (server: http.Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe("I15: error routes receive the thrown error in req.error", () => {
  let url = ""
  before(async () => {
    const app = createServer()
    const echo = (req: Any, res: Any) =>
      res.json({
        hasError: req.error !== undefined,
        message: req.error?.message,
        status: req.error?.status,
        code: res.statusCode
      })
    app.get("/error/403", echo)
    app.get("/error/500", echo)
    app.get("/upload", () => {
      throw new errors.HttpException("File size exceeds the limit", 403)
    })
    app.get("/forbidden", () => {
      throw new errors.ForbiddenException()
    })
    app.get("/crash", () => {
      throw new Error("db password in message")
    })
    url = await listen(http.createServer((req, res) => app.handleRequest(req, res)))
  })

  it("a thrown HttpException's message and status reach the route", async () => {
    const res = await fetch(`${url}/upload`)
    assert.strictEqual(res.status, 403)
    assert.deepStrictEqual(await res.json(), {
      hasError: true,
      message: "File size exceeds the limit",
      status: 403,
      code: 403
    })
  })

  it("an exception class's default message too", async () => {
    assert.deepStrictEqual(await (await fetch(`${url}/forbidden`)).json(), {
      hasError: true,
      message: "Forbidden",
      status: 403,
      code: 403
    })
  })

  it("a plain Error reaches /error/500 as it was thrown (the route decides what to show)", async () => {
    const res = await fetch(`${url}/crash`)
    assert.strictEqual(res.status, 500)
    const body = await res.json()
    assert.strictEqual(body.hasError, true)
    assert.strictEqual(body.message, "db password in message")
  })

  it("a direct GET /error/403 has no req.error", async () => {
    const res = await fetch(`${url}/error/403`)
    assert.deepStrictEqual(await res.json(), { hasError: false, code: 200 })
  })
})

describe("I15: the template's ErrorController", () => {
  let url = ""
  before(async () => {
    const rewrite = (source: string) =>
      source.replace(
        /from "@lyra-js\/core"/g,
        `from ${JSON.stringify(pathToFileURL(path.join(coreRoot, "src", "index.ts")).href)}`
      )
    const controllerDir = path.join(process.cwd(), "src", "controller")
    fs.mkdirSync(controllerDir, { recursive: true })
    fs.writeFileSync(
      path.join(controllerDir, "ErrorController.ts"),
      rewrite(fs.readFileSync(path.join(templateSrc, "controller", "ErrorController.ts"), "utf8"))
    )
    fs.writeFileSync(
      path.join(controllerDir, "ThrowingController.ts"),
      rewrite(`import { Controller, Get, HttpException, Route } from "@lyra-js/core"

@Route({ path: "/throwing" })
export class ThrowingController extends Controller {
  @Get("/:status")
  fail(): void {
    const status = Number(this.req.params.status)
    throw status === 500 ? new Error("internal detail") : new HttpException(\`thrown \${status}\`, status as Any)
  }
}
type Any = any
`)
    )
    const app = createServer()
    const server = await app.listen(0)
    servers.push(server)
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  for (const status of [400, 401, 403, 404, 409]) {
    it(`${status}: answers the thrown message`, async () => {
      const res = await fetch(`${url}/throwing/${status}`)
      assert.strictEqual(res.status, status)
      const body = await res.json()
      assert.strictEqual(body.message, `thrown ${status}`)
      assert.strictEqual(body.statusCode, status)
    })
  }

  it("422: the thrown message in errors (the route's shape kept)", async () => {
    const body = await (await fetch(`${url}/throwing/422`)).json()
    assert.strictEqual(body.errors, "thrown 422")
  })

  it("500: a fixed text, never the thrown message", async () => {
    const res = await fetch(`${url}/throwing/500`)
    assert.strictEqual(res.status, 500)
    assert.strictEqual((await res.json()).message, "An unexpected error occurred")
  })

  it("a direct GET /error/403 answers the default text", async () => {
    const body = await (await fetch(`${url}/error/403`)).json()
    assert.strictEqual(body.message, "You don't have permission to access this resource")
  })
})
