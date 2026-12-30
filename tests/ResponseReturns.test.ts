import "reflect-metadata"

import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import http from "node:http"
import { AddressInfo } from "node:net"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * I17: res.json() / send() / xml() / html() / text() / redirect() return the response, as Express does, and so do the
 * Controller helpers that answer (ok, forbidden..., render, redirect). A helper that answers a refusal and returns that
 * value ("the answer when refused, else null") is then truthy for its caller, which stops instead of running on.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let leave: () => void
let createServer: Any
let Controller: Any
let TemplateRenderer: Any
const servers: http.Server[] = []

before(async () => {
  leave = enterTmpProject()
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  ;({ Controller } = await import("../src/server/Controller.ts"))
  ;({ TemplateRenderer } = await import("../src/ssr/index.ts"))
  const { logger } = await import("../src/logger/index.ts")
  for (const level of ["error", "warn", "info", "success", "debug"]) (logger as Any)[level] = () => {}
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

const serve = async (setup: (app: Any) => void) => {
  const app = createServer()
  setup(app)
  const server = http.createServer((req, res) => app.handleRequest(req, res))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe("I17: the res methods that answer return the response", () => {
  for (const method of ["json", "send", "xml", "html", "text"]) {
    it(`res.${method}() returns res (and again once the headers were sent)`, async () => {
      let first: Any
      let second: Any
      let res: Any
      const url = await serve((app) =>
        app.get("/r", (_req: Any, r: Any) => {
          res = r
          first = r.status(200)[method]({ a: 1 })
          second = r[method]({ b: 2 })
        })
      )
      assert.strictEqual((await fetch(`${url}/r`)).status, 200)
      assert.strictEqual(first, res)
      assert.strictEqual(second, res)
    })
  }

  it("res.redirect() returns res", async () => {
    let returned: Any
    let res: Any
    const url = await serve((app) =>
      app.get("/r", (_req: Any, r: Any) => {
        res = r
        returned = r.redirect(301, "/elsewhere")
      })
    )
    assert.strictEqual((await fetch(`${url}/r`, { redirect: "manual" })).status, 301)
    assert.strictEqual(returned, res)
  })

  it('a helper answering a refusal ("the answer, else null") stops the route: the refused step never runs', async () => {
    let disabled = false
    const refusal = (req: Any, res: Any) =>
      req.query.password === "right" ? null : res.status(403).json({ message: "Wrong password" })
    const url = await serve((app) =>
      app.post("/two-factor/disable", (req: Any, res: Any) => {
        const refused = refusal(req, res)
        if (refused) return refused
        disabled = true
        return res.json({ disabled })
      })
    )
    const refused = await fetch(`${url}/two-factor/disable?password=wrong`, { method: "POST" })
    assert.strictEqual(refused.status, 403)
    assert.strictEqual(disabled, false)
    const allowed = await fetch(`${url}/two-factor/disable?password=right`, { method: "POST" })
    assert.deepStrictEqual(await allowed.json(), { disabled: true })
  })
})

describe("I17: the Controller helpers that answer return the response", () => {
  const helpers: [string, Any[], number][] = [
    ["ok", [{ a: 1 }], 200],
    ["created", [{ a: 1 }], 201],
    ["noContent", [], 204],
    ["badRequest", ["bad"], 400],
    ["unauthorized", [], 401],
    ["forbidden", [], 403],
    ["notFound", ["missing"], 404],
    ["conflict", ["taken"], 409],
    ["unprocessableEntity", [{ email: "invalid" }], 422],
    ["serverError", [new Error("boom")], 500],
    ["respond", [418, { tea: true }], 418],
    ["redirect", ["https://example.com", 301], 301],
    ["redirectToPath", ["/users", 302], 302]
  ]

  for (const [helper, args, status] of helpers) {
    it(`this.${helper}() returns the response (${status})`, async () => {
      let returned: Any
      let res: Any
      class TestController extends Controller {}
      const url = await serve((app) =>
        app.get("/r", (req: Any, r: Any) => {
          const controller = new TestController()
          controller.req = req
          controller.res = r
          res = r
          returned = controller[helper](...args)
        })
      )
      assert.strictEqual((await fetch(`${url}/r`, { redirect: "manual" })).status, status)
      assert.strictEqual(returned, res)
    })
  }

  for (const helper of ["render", "renderStatic"]) {
    it(`${helper}() resolves to the response`, async () => {
      const renderer = TemplateRenderer.getInstance()
      const original = { isConfigured: renderer.isConfigured, render: renderer.render }
      renderer.isConfigured = () => true
      renderer.render = async () => "<p>hi</p>"
      try {
        let returned: Any
        let res: Any
        class TestController extends Controller {}
        const url = await serve((app) =>
          app.get("/r", async (req: Any, r: Any) => {
            res = r
            if (helper === "renderStatic") {
              returned = await Controller.renderStatic(r, "page.ejs")
            } else {
              const controller = new TestController()
              controller.req = req
              controller.res = r
              returned = await controller.render("page.ejs")
            }
          })
        )
        const answer = await fetch(`${url}/r`)
        assert.strictEqual(await answer.text(), "<p>hi</p>")
        assert.strictEqual(returned, res)
      } finally {
        renderer.isConfigured = original.isConfigured
        renderer.render = original.render
      }
    })
  }
})
