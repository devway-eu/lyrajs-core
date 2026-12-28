import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * F14: importing the core no longer keeps a process alive; shutdown() for scripts; app.close() (in-flight requests
 * get a timeout, then the remaining connections are destroyed); opt-in graceful shutdown on signals.
 * Each case runs in a child process: "the process exits by itself" is what is tested.
 */

const coreRoot = path.resolve(import.meta.dirname, "..")
const tsxCli = path.join(coreRoot, "node_modules", "tsx", "dist", "cli.mjs")
const core = pathToFileURL(path.join(coreRoot, "src", "index.ts")).href
let leave: () => void
let project = ""

before(() => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  project = process.cwd()
})

after(() => leave?.())

/** Runs a script in the temporary project; answers its exit code, output and duration (killed after `timeoutMs`) */
const run = (name: string, source: string, timeoutMs = 15000) =>
  new Promise<{ code: number | null; output: string; ms: number; killed: boolean }>((resolve) => {
    const file = path.join(project, `${name}.ts`)
    fs.writeFileSync(file, source)
    const started = Date.now()
    // The parent's tsx passes its (relative) --tsconfig in the environment: give the child the absolute path
    const env = { ...process.env, TSX_TSCONFIG_PATH: path.join(coreRoot, "tsconfig.test.json") }
    const child = spawn(process.execPath, [tsxCli, "--tsconfig", path.join(coreRoot, "tsconfig.test.json"), file], { cwd: project, env })
    let output = ""
    child.stdout.on("data", (d) => (output += d))
    child.stderr.on("data", (d) => (output += d))
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      child.kill()
    }, timeoutMs)
    child.on("exit", (code) => {
      clearTimeout(timer)
      resolve({ code, output, ms: Date.now() - started, killed })
    })
  })

describe("F14: scripts exit by themselves", () => {
  it("importing the core keeps nothing open", async () => {
    const result = await run("import-only", `await import(${JSON.stringify(core)})\nconsole.log("imported")\n`)
    assert.strictEqual(result.killed, false, result.output)
    assert.strictEqual(result.code, 0, result.output)
  })

  it("after using the database pool, await shutdown() lets it exit", async () => {
    const result = await run(
      "shutdown",
      `const { db, shutdown } = await import(${JSON.stringify(core)})
await db.query("SELECT 1").catch(() => {}) // no server: the pool tried anyway
await shutdown()
await shutdown() // idempotent
console.log("done")
`
    )
    assert.strictEqual(result.killed, false, result.output)
    assert.match(result.output, /done/)
  })
})

describe("app.close()", () => {
  it("stops the server, waits for in-flight requests up to the timeout, then destroys the rest; idempotent", async () => {
    const result = await run(
      "close",
      `const { createServer } = await import(${JSON.stringify(core)})
const app = createServer()
app.get("/quick", async (_req, res) => {
  await new Promise((r) => setTimeout(r, 100))
  res.status(200).json({ ok: true })
})
app.get("/slow", () => new Promise(() => {})) // never answers (a stuck download, an open stream)
const server = await app.listen(0)
const port = server.address().port
const quick = fetch("http://127.0.0.1:" + port + "/quick").then((r) => r.status)
const slow = fetch("http://127.0.0.1:" + port + "/slow").then((r) => "answered " + r.status, () => "destroyed")
await new Promise((r) => setTimeout(r, 50))
const started = Date.now()
await app.close({ timeout: 300 })
await app.close()
console.log("quick", await quick)
console.log("slow", await slow)
console.log("closed in", Date.now() - started)
`
    )
    assert.strictEqual(result.killed, false, result.output)
    assert.match(result.output, /quick 200/)
    assert.match(result.output, /slow destroyed/)
    const ms = Number(result.output.match(/closed in (\d+)/)?.[1])
    assert.ok(ms >= 250 && ms < 3000, result.output)
  })
})

describe("graceful shutdown on signals (opt-in)", () => {
  it("listen(port, { gracefulShutdown: true }): SIGTERM closes the app and the process exits", async () => {
    const result = await run(
      "signal",
      `const { createServer } = await import(${JSON.stringify(core)})
const app = createServer()
await app.listen(0, { gracefulShutdown: { timeout: 500 } })
console.log("listening")
process.emit("SIGTERM", "SIGTERM")
`
    )
    assert.strictEqual(result.killed, false, result.output)
    assert.strictEqual(result.code, 0, result.output)
  })

  it("without the option, signals are left to the app", async () => {
    const result = await run(
      "no-signal",
      `const { createServer } = await import(${JSON.stringify(core)})
const app = createServer()
await app.listen(0)
console.log("handlers", process.listenerCount("SIGTERM"), process.listenerCount("SIGINT"))
await app.close()
`
    )
    assert.match(result.output, /handlers 0 0/)
    assert.strictEqual(result.killed, false, result.output)
  })
})
