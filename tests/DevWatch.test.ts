import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * I12: the template's dev script (tsx watch with --include on the auto-discovered folders) restarts when a new
 * controller file is added: discovered files are imported dynamically, so tsx alone never watched a new one.
 */

const coreRoot = path.resolve(import.meta.dirname, "..")
const tsxCli = path.join(coreRoot, "node_modules", "tsx", "dist", "cli.mjs")
const templatePackage = path.resolve(coreRoot, "..", "lyrajs-template", "template", "package.json")
let leave: () => void
let project = ""

before(() => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  project = process.cwd()
})

after(() => leave?.())

describe("dev watcher", () => {
  it("the template's dev script watches the auto-discovered folders and config", () => {
    const dev = JSON.parse(fs.readFileSync(templatePackage, "utf8")).scripts.dev as string
    assert.match(dev, /^tsx watch /)
    for (const include of ["src/**/*", "config/**/*"]) assert.ok(dev.includes(`--include "${include}"`), dev)
  })

  it("tsx watch --include restarts when a new file appears in an included folder", async () => {
    fs.mkdirSync(path.join(project, "src", "controller"), { recursive: true })
    fs.writeFileSync(path.join(project, "src", "server.ts"), 'console.log("started", Date.now())\nsetInterval(() => {}, 1000)\n')
    // The parent's tsx passes its (relative) --tsconfig in the environment: give the child the absolute path
    const env = { ...process.env, TSX_TSCONFIG_PATH: path.join(coreRoot, "tsconfig.test.json") }
    const child = spawn(process.execPath, [tsxCli, "watch", "--include", "src/**/*", "--include", "config/**/*", "src/server.ts"], { cwd: project, env })
    let output = ""
    child.stdout.on("data", (d) => (output += d))
    child.stderr.on("data", (d) => (output += d))
    const starts = () => (output.match(/started/g) ?? []).length
    const waitFor = async (condition: () => boolean, ms: number) => {
      const until = Date.now() + ms
      while (!condition() && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
      return condition()
    }
    try {
      assert.ok(await waitFor(() => starts() === 1, 10000), output)
      fs.writeFileSync(path.join(project, "src", "controller", "NewController.ts"), "export class NewController {}\n")
      assert.ok(await waitFor(() => starts() >= 2, 10000), `no restart after a new controller:\n${output}`)
    } finally {
      // The watcher and the server it started: on Windows, kill() ends only the watcher, and the server left running
      // keeps the project folder as its working directory (the cleanup would fail with EPERM)
      const exited = new Promise((resolve) => child.once("exit", resolve))
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"])
      else child.kill()
      await exited
    }
  })
})
