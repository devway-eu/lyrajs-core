import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * F19 / F18 / I13: dependency injection.
 * - services and repositories get the built-ins (mailer, logger, multipartParser, fileManager)
 * - discovery registers classes only; an import error is logged; injection never hides an existing method or a
 *   field with a value, but fills a field declared only for typing (own property set to undefined)
 * - "di discovery": "legacy" (default, warns for classes injected only because they're exported) | "strict"
 * - app.resolve(name | class)
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const coreRoot = path.resolve(import.meta.dirname, "..")
const coreUrl = (file: string) => pathToFileURL(path.join(coreRoot, "src", file)).href

let leave: () => void
let createServer: Any
let Controller: Any
let mailer: Any
let logger: Any
let logs: { level: string; message: string }[] = []
/** Every log of the file (once-per-process warnings are logged by the first app started) */
const allLogs: { level: string; message: string }[] = []
const servers: Any[] = []

const startApp = async (setup: (app: Any) => void = () => {}) => {
  const app = createServer()
  setup(app)
  const server = await app.listen(0)
  servers.push(server)
  return app
}

before(async () => {
  leave = enterTmpProject()
  const services = path.join(process.cwd(), "src", "services")
  fs.mkdirSync(services, { recursive: true })

  // A service file exporting more than its service (what Thinknaps' PasswordResetService.ts does), in an order where
  // the plain function and the arrow function come before the service (namespace keys are sorted)
  fs.writeFileSync(
    path.join(services, "TokenService.ts"),
    `import { Service } from ${JSON.stringify(coreUrl("server/Service.ts"))}
export const BuildKey = () => "key"
export function Format() { (globalThis as any).__formatRan = true; return "formatted" }
export class PasswordResetError extends Error {}
export class TokenService extends Service {
  builtIns() {
    const self = this as any
    return {
      mailer: typeof self.mailer?.send,
      logger: typeof self.logger?.warn,
      fileManager: typeof self.fileManager,
      multipartParser: typeof self.multipartParser
    }
  }
}
`
  )

  // Plain JavaScript: class fields use define semantics (like useDefineForClassFields / ES2022 targets), so
  // "mailer;" makes an own property set to undefined: it must still be injected
  fs.writeFileSync(
    path.join(services, "DeclaredService.js"),
    `import { Service } from ${JSON.stringify(coreUrl("server/Service.ts"))}
export class DeclaredService extends Service {
  mailer;
  tokenService;
  label = "kept";
}
`
  )

  // A class named after its file but not extending Service (convention), and an @Injectable one
  fs.writeFileSync(
    path.join(services, "PlainHelper.ts"),
    `export class PlainHelper { hello() { return "hi" } }
export class StrayFormatter {}
`
  )
  fs.writeFileSync(
    path.join(services, "Decorated.ts"),
    `import { Injectable } from ${JSON.stringify(coreUrl("server/decorators/Injectable.ts"))}
export class Unrelated {}
Injectable()(Unrelated)
`
  )

  // A file that fails on import
  fs.writeFileSync(path.join(services, "BrokenService.ts"), `throw new Error("broken on import")\nexport class BrokenService {}\n`)

  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  ;({ Controller } = await import("../src/server/Controller.ts"))
  ;({ mailer } = await import("../src/mailer/index.ts"))
  ;({ logger } = await import("../src/logger/index.ts"))
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    logger[level] = (message: string) => {
      logs.push({ level, message: String(message) })
      allLogs.push({ level, message: String(message) })
    }
  }
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  leave?.()
  setImmediate(() => process.exit(process.exitCode ?? 0)) // imported modules keep handles open (F14)
})

beforeEach(() => {
  logs = []
})

const warnings = () => logs.filter((l) => l.level === "warn").map((l) => l.message)

describe("F19: services get the built-ins", () => {
  it("this.mailer / this.logger / fileManager / multipartParser in a discovered service", async () => {
    const app = await startApp()
    const tokenService = app.resolve("tokenService")
    assert.deepStrictEqual(tokenService.builtIns(), {
      mailer: "function",
      logger: "function",
      fileManager: "object",
      multipartParser: "object"
    })
    assert.strictEqual(tokenService.mailer, mailer)
  })

  it("a built-in registered by the app (app.register(x, 'logger')) is kept", async () => {
    const customLogger = { warn() {}, info() {}, error() {} }
    const app = await startApp((a) => a.register(customLogger, "logger"))
    assert.strictEqual(app.resolve("logger"), customLogger)
    assert.strictEqual(app.resolve("tokenService").logger, customLogger)
  })
})

describe("F18: discovery and injection", () => {
  it("plain and arrow functions are not registered, nor run, and don't stop the file's other exports", async () => {
    ;(globalThis as Any).__formatRan = false
    const app = await startApp()
    assert.strictEqual((globalThis as Any).__formatRan, false)
    assert.throws(() => app.resolve("format"), /not registered/)
    assert.throws(() => app.resolve("buildKey"), /not registered/)
    assert.ok(app.resolve("tokenService"))
  })

  it("an import error is logged with the file, not swallowed", async () => {
    await startApp()
    assert.ok(warnings().some((m) => m.includes("BrokenService.ts") && m.includes("broken on import")), JSON.stringify(logs))
  })

  it("a declared-only field (own property set to undefined) is injected", async () => {
    const app = await startApp()
    const declared = app.resolve("declaredService")
    assert.ok(Object.prototype.hasOwnProperty.call(declared, "mailer"))
    assert.strictEqual(declared.mailer, mailer)
    assert.strictEqual(declared.tokenService, app.resolve("tokenService"))
  })

  it("a method or a field with a value is kept, with one warning per class and name", async () => {
    const app = await startApp()
    class AuthController extends Controller {
      tokenService = "mine"
      passwordResetError(error: unknown) {
        return `handled ${String(error)}`
      }
    }
    const first = new AuthController()
    ;(app as Any).diContainer.injectIntoController(first)
    assert.strictEqual(first.passwordResetError("x"), "handled x")
    assert.strictEqual(first.tokenService, "mine")
    assert.strictEqual(first.mailer, mailer) // the rest is injected

    const second = new AuthController()
    ;(app as Any).diContainer.injectIntoController(second)
    const kept = warnings().filter((m) => m.includes("AuthController"))
    assert.strictEqual(kept.length, 2, JSON.stringify(kept)) // passwordResetError, tokenService: once each
    assert.ok(kept.some((m) => m.includes("passwordResetError")))
    assert.ok(kept.some((m) => m.includes("tokenService")))
  })

  it('"legacy" (default): a class injected only because it is exported warns (deprecation)', async () => {
    const app = await startApp()
    assert.ok(app.resolve("passwordResetError"))
    assert.ok(app.resolve("strayFormatter"))
    const deprecations = allLogs.filter((l) => l.level === "warn" && /di discovery/.test(l.message)).map((l) => l.message)
    assert.strictEqual(deprecations.length, 2, JSON.stringify(deprecations)) // once per class, whatever the number of apps
    assert.ok(deprecations.some((m) => m.includes("PasswordResetError") && m.includes("TokenService.ts")), JSON.stringify(deprecations))
    assert.ok(deprecations.some((m) => m.includes("StrayFormatter")))
    // classes named after their file, extending Service, or @Injectable don't warn
    for (const name of ["TokenService", "DeclaredService", "PlainHelper", "Unrelated"]) {
      assert.ok(!deprecations.some((m) => m.includes(` ${name} `)), name)
    }
  })

  it('"strict": only classes named after their file, extending Service / Repository, or @Injectable', async () => {
    const app = await startApp((a) => a.setSetting("di discovery", "strict"))
    assert.ok(app.resolve("tokenService"))
    assert.ok(app.resolve("declaredService"))
    assert.ok(app.resolve("plainHelper"))
    assert.ok(app.resolve("unrelated"))
    assert.throws(() => app.resolve("passwordResetError"), /not registered/)
    assert.throws(() => app.resolve("strayFormatter"), /not registered/)
    assert.ok(!warnings().some((m) => /di discovery/.test(m)))
  })

  it("an invalid di discovery value throws when set", () => {
    assert.throws(() => createServer().setSetting("di discovery", "loose"), /di discovery/)
  })
})

describe("I13: app.resolve", () => {
  it("by name or by class, after listen()", async () => {
    const app = await startApp()
    const byName = app.resolve("tokenService")
    const { TokenService } = await import(pathToFileURL(path.join(process.cwd(), "src", "services", "TokenService.ts")).href)
    assert.strictEqual(app.resolve(TokenService), byName)
    assert.strictEqual(app.resolve("mailer"), mailer)
  })

  it("before registration: a clear error", () => {
    assert.throws(() => createServer().resolve("tokenService"), /listen\(\)|autoRegister/)
  })

  it("an unknown name: a clear error", async () => {
    const app = await startApp()
    assert.throws(() => app.resolve("nothingHere"), /"nothingHere" is not registered/)
  })
})
