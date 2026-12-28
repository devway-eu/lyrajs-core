import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * fixtures:load uses the app's discovery (one shared module): the same rule ("di discovery", from
 * config/parameters.yaml di_discovery or the 2.6 default "legacy"; app.setSetting overrides it), the built-ins
 * (logger, mailer, fileManager, multipartParser) for fixtures and services, import errors logged with the file. In
 * legacy mode one summary warning line, not one per class. Tables truncated on one connection, foreign key checks
 * restored in all cases; exit code 0 / 1 (child process).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const coreRoot = path.resolve(import.meta.dirname, "..")
const coreUrl = (file: string) => JSON.stringify(pathToFileURL(path.join(coreRoot, "src", file)).href)
const tsxCli = path.join(coreRoot, "node_modules", "tsx", "dist", "cli.mjs")

let leave: () => void
let project = ""
let LoadFixturesCommand: Any
let db: Any
let logger: Any
let createServer: Any
let warnings: string[] = []
let connectionCalls: string[] = []
let poolCalls: string[] = []
let released = 0
let failTruncate: string | null = null
const original: Any = {}

const write = (file: string, source: string) => {
  fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true })
  fs.writeFileSync(path.join(project, file), source)
}
const setDiscovery = (value: string | null) =>
  fs.writeFileSync(
    path.join(project, "config", "parameters.yaml"),
    'parameters:\n  api_name: "test"\n  api_version: "1.0.0"\n  api_env: "test"\n' + (value ? `  di_discovery: "${value}"\n` : "")
  )

const PROJECT_FILES: Record<string, string> = {
  "src/entity/Post.ts": "export class Post { id: number | null = null }\n",
  // A table name set on the class (what @Table stores): read from the class, not the instance
  "src/entity/UserAccount.ts": `import "reflect-metadata"
export class UserAccount { id: number | null = null }
Reflect.defineMetadata("entity:table", "user_account", UserAccount)
`,
  "src/services/MailingService.ts": `import { Service } from ${coreUrl("server/Service.ts")}
export class MailingService extends Service {
  builtIns() {
    const self = this as any
    return { logger: typeof self.logger?.warn, mailer: typeof self.mailer?.send, fileManager: typeof self.fileManager?.scope, userRepository: typeof self.userRepository }
  }
}
`,
  // Injected only because the file exports it: legacy yes (with the summary warning), strict no
  "src/services/helpers.ts": "export class SlugHelper { slug(s: string) { return s.toLowerCase() } }\n",
  "src/services/BrokenService.ts": 'throw new Error("boom at import")\n',
  "src/repository/UserRepository.ts": `import { Repository } from ${coreUrl("orm/Repository.ts")}
import { UserAccount } from "../entity/UserAccount.ts"
export class UserRepository extends Repository<any> {
  constructor() {
    super(UserAccount)
  }
}
`,
  "src/fixtures/PostFixtures.ts": `import { Fixture } from ${coreUrl("orm/Fixture.ts")}
import { UserFixtures } from "./UserFixtures.ts"
export class PostFixtures extends Fixture {
  dependencies = [UserFixtures]
  async load() { (globalThis as any).__fixtureLog.push({ name: "PostFixtures" }) }
}
`,
  "src/fixtures/UserFixtures.ts": `import { Fixture } from ${coreUrl("orm/Fixture.ts")}
export class UserFixtures extends Fixture {
  async load() {
    const self = this as any
    ;(globalThis as any).__fixtureLog.push({
      name: "UserFixtures",
      has: {
        userRepository: typeof self.userRepository?.save,
        mailingService: typeof self.mailingService?.builtIns,
        slugHelper: typeof self.slugHelper,
        logger: typeof self.logger?.warn,
        mailer: typeof self.mailer?.send,
        fileManager: typeof self.fileManager?.scope,
        multipartParser: typeof self.multipartParser,
        bcrypt: typeof self.bcrypt?.hash
      },
      serviceBuiltIns: self.mailingService?.builtIns()
    })
  }
}
`
}

before(async () => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  project = process.cwd()
  for (const [file, source] of Object.entries(PROJECT_FILES)) write(file, source)
  ;({ LoadFixturesCommand } = await import("../src/cli/commands/LoadFixturesCommand.ts"))
  ;({ db } = await import("../src/orm/Database.ts"))
  ;({ logger } = await import("../src/logger/index.ts"))
  ;({ createServer } = await import("../src/server/LyraServer.ts"))
  original.query = db.query
  original.getConnection = db.getConnection
  original.warn = logger.warn
  logger.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "))
  db.query = async (sql: string) => {
    poolCalls.push(sql)
    return [[], []]
  }
  db.getConnection = async () => ({
    query: async (sql: string) => {
      connectionCalls.push(sql)
      if (failTruncate && sql.includes(failTruncate)) throw new Error("truncate failed")
      return [[], []]
    },
    release: () => {
      released++
    }
  })
})

after(() => {
  db.query = original.query
  db.getConnection = original.getConnection
  logger.warn = original.warn
  leave?.()
})

beforeEach(() => {
  ;(globalThis as Any).__fixtureLog = []
  warnings = []
  connectionCalls = []
  poolCalls = []
  released = 0
  failTruncate = null
  setDiscovery(null)
})

const discoveryWarnings = () => warnings.filter((w) => /di discovery/.test(w))

describe("fixtures:load discovery: the app's rule", () => {
  it("legacy (2.6 default): fixtures and services get repositories, services, built-ins; one summary line", async () => {
    await new LoadFixturesCommand().run()
    const log = (globalThis as Any).__fixtureLog
    assert.deepStrictEqual(log.map((l: Any) => l.name), ["UserFixtures", "PostFixtures"]) // dependencies first
    assert.deepStrictEqual(log[0].has, {
      userRepository: "function",
      mailingService: "function",
      slugHelper: "object",
      logger: "function",
      mailer: "function",
      fileManager: "function",
      multipartParser: "object",
      bcrypt: "function"
    })
    assert.deepStrictEqual(log[0].serviceBuiltIns, { logger: "function", mailer: "function", fileManager: "function", userRepository: "object" })
    assert.strictEqual(discoveryWarnings().length, 1, discoveryWarnings().join("\n"))
    assert.match(discoveryWarnings()[0], /SlugHelper/)
  })

  it("a file that fails to import is logged with its name; the other classes are still registered", async () => {
    await new LoadFixturesCommand().run()
    assert.ok(warnings.some((w) => /src\/services\/BrokenService\.ts/.test(w) && /boom at import/.test(w)), warnings.join("\n"))
    assert.strictEqual((globalThis as Any).__fixtureLog[0].has.mailingService, "function")
  })

  it('config/parameters.yaml di_discovery: "strict": no implicit class, no warning', async () => {
    setDiscovery("strict")
    await new LoadFixturesCommand().run()
    assert.strictEqual((globalThis as Any).__fixtureLog[0].has.slugHelper, "undefined")
    assert.strictEqual((globalThis as Any).__fixtureLog[0].has.mailingService, "function")
    assert.deepStrictEqual(discoveryWarnings(), [])
  })

  it("the app reads di_discovery from the config too; app.setSetting overrides it; an invalid value throws", () => {
    setDiscovery("strict")
    assert.strictEqual(createServer().getSetting("di discovery"), "strict")
    assert.strictEqual(createServer().setSetting("di discovery", "legacy").getSetting("di discovery"), "legacy")
    setDiscovery("lenient")
    assert.throws(() => createServer(), /di_discovery/)
    setDiscovery(null)
    assert.strictEqual(createServer().getSetting("di discovery"), "legacy")
  })
})

describe("fixtures:load emptying the database", () => {
  it("foreign key checks and every TRUNCATE on one connection, the table name from the class", async () => {
    await new LoadFixturesCommand().run()
    assert.strictEqual(connectionCalls[0], "SET FOREIGN_KEY_CHECKS = 0")
    assert.strictEqual(connectionCalls[connectionCalls.length - 1], "SET FOREIGN_KEY_CHECKS = 1")
    const truncates = connectionCalls.filter((sql) => sql.startsWith("TRUNCATE"))
    assert.deepStrictEqual(truncates.sort(), ["TRUNCATE TABLE `post`", "TRUNCATE TABLE `user_account`"])
    assert.deepStrictEqual(poolCalls.filter((sql) => /FOREIGN_KEY_CHECKS|TRUNCATE/.test(sql)), [])
    assert.strictEqual(released, 1)
  })

  it("a failing TRUNCATE: checks switched back on, connection released, no fixture loaded", async () => {
    failTruncate = "`post`"
    await assert.rejects(() => new LoadFixturesCommand().run(), /truncate failed/)
    assert.strictEqual(connectionCalls[connectionCalls.length - 1], "SET FOREIGN_KEY_CHECKS = 1")
    assert.strictEqual(released, 1)
    assert.deepStrictEqual((globalThis as Any).__fixtureLog, [])
  })
})

describe("fixtures:load exit code (child process)", () => {
  const runChild = (fixtureBody: string) => {
    const dir = fs.mkdtempSync(path.join(project, "child-"))
    fs.cpSync(path.join(project, "config"), path.join(dir, "config"), { recursive: true })
    fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }\n')
    fs.mkdirSync(path.join(dir, "src", "entity"), { recursive: true })
    fs.mkdirSync(path.join(dir, "src", "fixtures"), { recursive: true })
    fs.writeFileSync(
      path.join(dir, "src", "fixtures", "OneFixtures.ts"),
      `import { Fixture } from ${coreUrl("orm/Fixture.ts")}\nexport class OneFixtures extends Fixture { async load() { ${fixtureBody} } }\n`
    )
    fs.writeFileSync(
      path.join(dir, "run.ts"),
      `import { db } from ${coreUrl("orm/Database.ts")}
import { LoadFixturesCommand } from ${coreUrl("cli/commands/LoadFixturesCommand.ts")}
;(db as any).getConnection = async () => ({ query: async () => [[], []], release() {} })
;(db as any).end = async () => {}
await new LoadFixturesCommand().execute()
`
    )
    const env = { ...process.env, TSX_TSCONFIG_PATH: path.join(coreRoot, "tsconfig.test.json") }
    return new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(process.execPath, [tsxCli, "--tsconfig", path.join(coreRoot, "tsconfig.test.json"), "run.ts"], { cwd: dir, env })
      let output = ""
      child.stdout.on("data", (d) => (output += d))
      child.stderr.on("data", (d) => (output += d))
      const timer = setTimeout(() => child.kill(), 20000)
      child.on("exit", (code) => {
        clearTimeout(timer)
        resolve({ code, output })
      })
    })
  }

  it("success: exit 0, 'Fixtures loaded'", async () => {
    const { code, output } = await runChild("")
    assert.strictEqual(code, 0, output)
    assert.match(output, /Fixtures loaded/)
  })

  it("a fixture that throws: exit 1, the error printed, no 'Fixtures loaded'", async () => {
    const { code, output } = await runChild('throw new Error("fixture exploded")')
    assert.strictEqual(code, 1, output)
    assert.match(output, /fixture exploded/)
    assert.doesNotMatch(output, /Fixtures loaded/)
  })
})
