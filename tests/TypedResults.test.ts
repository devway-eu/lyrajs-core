import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import { spawnSync } from "node:child_process"
import path from "node:path"

import { fakeDb, setupFakeDb, teardownFakeDb } from "./helpers/fakeDb.ts"

/**
 * I9 typed results / I8 JSON columns.
 * - types: tests/types/typedResults.types.ts, compiled with tsc (QueriesBatcher tuples, execute<R = unknown>, Json<T>)
 * - JSON columns declared on the entity come back parsed when the driver answers a string (MariaDB), left alone when
 *   already an object (MySQL); invalid JSON is kept as a string with one warning per column
 * - saving a string that holds a JSON object / array to a JSON column warns once per column (double encoding)
 * - LyraConsole accepts any value (an Error prints its message)
 * - Maestro generates JSON columns as `Json`
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const coreRoot = path.resolve(import.meta.dirname, "..")

let Repository: Any
let QueryBuilder: Any
let Column: Any
let Table: Any
let logger: Any
let logs: { level: string; message: string }[] = []

let workRepo: Any
let Work: Any

before(async () => {
  await setupFakeDb()
  ;({ Repository } = await import("../src/orm/Repository.ts"))
  ;({ QueryBuilder } = await import("../src/orm/QueryBuilder.ts"))
  ;({ Column, Table } = await import("../src/orm/decorator/index.ts"))
  ;({ logger } = await import("../src/logger/index.ts"))
  for (const level of ["error", "warn", "info", "success", "debug"]) {
    logger[level] = (message: string) => logs.push({ level, message: String(message) })
  }

  Work = class Work {
    id: number | null = null
    title: string = ""
    settings: Any = null
    notes: Any = null
    summary: string | null = null
  }
  Column({ type: "bigint", pk: true })(Work.prototype, "id")
  Column({ type: "varchar", size: 255 })(Work.prototype, "title")
  Column({ type: "json", nullable: true })(Work.prototype, "settings")
  Column({ type: "json", nullable: true })(Work.prototype, "notes")
  Column({ type: "text", nullable: true })(Work.prototype, "summary")
  Table()(Work)
  workRepo = new (class extends Repository<Any> {
    constructor() {
      super(Work)
    }
  })()
})

after(teardownFakeDb)
beforeEach(() => {
  fakeDb.reset()
  logs = []
})

const warnings = () => logs.filter((l) => l.level === "warn")

describe("I9 / I17: types (tsc)", () => {
  it("tests/types/*.types.ts compile (typed results, handlers returning the response), every @ts-expect-error is an error", () => {
    const tsc = path.join(coreRoot, "node_modules", "typescript", "bin", "tsc")
    const result = spawnSync(process.execPath, [tsc, "-p", path.join(coreRoot, "tests", "types", "tsconfig.json")], {
      encoding: "utf8"
    })
    assert.strictEqual(result.status, 0, result.stdout + result.stderr)
  })
})

describe("I8: JSON columns read back", () => {
  it("a JSON column answered as a string (MariaDB) is parsed", async () => {
    fakeDb.nextRows = [{ id: 1, title: "W", settings: '{"format":"pdf","chapters":[1,2]}', notes: "[1,2]", summary: null }]
    const work = await workRepo.find(1)
    assert.deepStrictEqual(work.settings, { format: "pdf", chapters: [1, 2] })
    assert.deepStrictEqual(work.notes, [1, 2])
    assert.ok(work instanceof Work)
    assert.deepStrictEqual(warnings(), [])
  })

  it("a JSON column already answered as an object (MySQL) is left alone", async () => {
    const settings = { format: "epub" }
    fakeDb.nextRows = [{ id: 1, settings }]
    const work = await workRepo.find(1)
    assert.strictEqual(work.settings, settings)
  })

  it("a string that isn't valid JSON is kept, with one warning per column", async () => {
    fakeDb.nextRows = [
      { id: 1, settings: "not json" },
      { id: 2, settings: "still not json" }
    ]
    const works = await workRepo.findAll()
    assert.strictEqual(works[0].settings, "not json")
    assert.strictEqual(works[1].settings, "still not json")
    assert.strictEqual(warnings().length, 1)
    assert.match(warnings()[0].message, /work\.settings/)

    await workRepo.findAll()
    assert.strictEqual(warnings().length, 1) // once per column, not per query
  })

  it("a column that isn't declared JSON is never parsed", async () => {
    fakeDb.nextRows = [{ id: 1, summary: '{"a":1}' }]
    const work = await workRepo.find(1)
    assert.strictEqual(work.summary, '{"a":1}')
  })

  it("applies to findOneBy, findBy, findAll and QueryBuilder with an entity", async () => {
    const row = () => [{ id: 1, settings: '{"x":1}' }]
    fakeDb.nextRows = row()
    assert.deepStrictEqual((await workRepo.findOneBy({ id: 1 })).settings, { x: 1 })
    fakeDb.nextRows = row()
    assert.deepStrictEqual((await workRepo.findBy({ id: 1 }))[0].settings, { x: 1 })
    fakeDb.nextRows = row()
    assert.deepStrictEqual((await workRepo.findAll())[0].settings, { x: 1 })
    fakeDb.nextRows = row()
    assert.deepStrictEqual((await new QueryBuilder(Work).selectFrom("work").fetch())[0].settings, { x: 1 })
    fakeDb.nextRows = row()
    const [rows] = await new QueryBuilder(Work).selectFrom("work").execute()
    assert.deepStrictEqual(rows[0].settings, { x: 1 })
  })

  it("raw queries / builders without an entity are left as they come", async () => {
    fakeDb.nextRows = [{ id: 1, settings: '{"x":1}' }]
    const rows = await new QueryBuilder().raw("SELECT * FROM work", []).fetch()
    assert.strictEqual(rows[0].settings, '{"x":1}')
  })

  it("a class default that is a string is not parsed (only values from the database)", async () => {
    const Draft = class Draft {
      id: number | null = null
      settings: Any = "[default]"
    }
    Column({ type: "bigint", pk: true })(Draft.prototype, "id")
    Column({ type: "json" })(Draft.prototype, "settings")
    Table()(Draft)
    const repo = new (class extends Repository<Any> {
      constructor() {
        super(Draft)
      }
    })()
    fakeDb.nextRows = [{ id: 1 }]
    assert.strictEqual((await repo.find(1)).settings, "[default]")
  })
})

describe("I8: the field packet says whether the driver already decoded the JSON", () => {
  const JSON_TYPE = 245 // MySQL native JSON: mysql2 decodes it
  const LONGTEXT_TYPE = 252 // MariaDB: JSON stored as text

  it("MySQL native JSON column: a string value is a JSON string, left as it is (\"123\" stays \"123\")", async () => {
    fakeDb.nextRows = [{ id: 1, settings: "123", notes: "hello" }]
    fakeDb.nextFields = [{ name: "id", columnType: 8 }, { name: "settings", columnType: JSON_TYPE }, { name: "notes", columnType: JSON_TYPE }]
    const work = await workRepo.find(1)
    assert.strictEqual(work.settings, "123")
    assert.strictEqual(work.notes, "hello")
    assert.deepStrictEqual(warnings(), []) // a JSON string is valid: no warning
  })

  it("MariaDB (LONGTEXT field): the string is parsed", async () => {
    fakeDb.nextRows = [{ id: 1, settings: '{"a":1}', notes: '"hello"' }]
    fakeDb.nextFields = [{ name: "settings", columnType: LONGTEXT_TYPE }, { name: "notes", columnType: LONGTEXT_TYPE }]
    const work = await workRepo.find(1)
    assert.deepStrictEqual(work.settings, { a: 1 })
    assert.strictEqual(work.notes, "hello")
  })

  it("no field packet: strings are parsed (as before)", async () => {
    fakeDb.nextRows = [{ id: 1, settings: '{"a":1}' }]
    fakeDb.nextFields = []
    assert.deepStrictEqual((await workRepo.find(1)).settings, { a: 1 })
  })

  it("applies to findBy / findAll and QueryBuilder with an entity", async () => {
    const rows = () => [{ id: 1, settings: "123" }]
    const fields = [{ name: "settings", columnType: JSON_TYPE }]
    fakeDb.nextRows = rows()
    fakeDb.nextFields = fields
    assert.strictEqual((await workRepo.findBy({ id: 1 }))[0].settings, "123")
    fakeDb.nextRows = rows()
    fakeDb.nextFields = fields
    assert.strictEqual((await workRepo.findAll())[0].settings, "123")
    fakeDb.nextRows = rows()
    fakeDb.nextFields = fields
    assert.strictEqual((await new QueryBuilder(Work).selectFrom("work").fetch())[0].settings, "123")
  })
})

describe("I8: double encoding on save", () => {
  it("a string holding a JSON object is stored as now (a JSON string), with one warning per column", async () => {
    await workRepo.save(Object.assign(new Work(), { title: "a", settings: '{"format":"pdf"}' }))
    const insert = fakeDb.calls.find((c) => c.sql.startsWith("INSERT"))!
    assert.strictEqual(insert.params[1], JSON.stringify('{"format":"pdf"}'))
    assert.strictEqual(warnings().length, 1)
    assert.match(warnings()[0].message, /work\.settings/)
    assert.match(warnings()[0].message, /double/i)

    await workRepo.save(Object.assign(new Work(), { title: "b", settings: '["x"]' }))
    assert.strictEqual(warnings().length, 1) // once per column
  })

  it("an object, or a string that isn't a JSON object / array, doesn't warn", async () => {
    await workRepo.save(Object.assign(new Work(), { title: "c", notes: { a: 1 } }))
    await workRepo.save(Object.assign(new Work(), { title: "d", notes: "plain text" }))
    await workRepo.save(Object.assign(new Work(), { title: "e", notes: "42" }))
    assert.deepStrictEqual(warnings(), [])
  })
})

describe("I9: LyraConsole accepts any value", () => {
  it("an Error prints its message (it printed {})", async () => {
    const { LyraConsole } = await import("../src/console/LyraConsole.ts")
    const printed: string[] = []
    const original = console.log
    console.log = (...args: unknown[]) => printed.push(args.map(String).join(" "))
    try {
      LyraConsole.error("Failed:", new Error("disk full"))
      LyraConsole.warn({ id: 1 })
      LyraConsole.info("plain")
    } finally {
      console.log = original
    }
    const output = printed.join("\n")
    assert.match(output, /Failed:/)
    assert.match(output, /disk full/)
    assert.doesNotMatch(output, /\{\}/)
    assert.match(output, /\{"id":1\}/)
    assert.match(output, /plain/)
  })
})

describe("I8: Maestro generates JSON columns as Json", () => {
  it("propertyString and importsString", async () => {
    const { EntityGeneratorHelper } = await import("../src/cli/utils/EntityGeneratorHelper.ts")
    assert.strictEqual(
      EntityGeneratorHelper.propertyString({ name: "settings", type: "json", nullable: true } as Any),
      "  settings: Json | null = null"
    )
    assert.strictEqual(EntityGeneratorHelper.propertyString({ name: "data", type: "json" } as Any), "  data: Json")
    assert.match(
      EntityGeneratorHelper.importsString([{ name: "settings", type: "json" }] as Any),
      /import \{ Column, Entity, Json, Table \} from "@lyra-js\/core"/
    )
    assert.match(
      EntityGeneratorHelper.importsString([{ name: "title", type: "varchar" }] as Any),
      /import \{ Column, Entity, Table \} from "@lyra-js\/core"/
    )
    // A JSON column added to an existing entity
    assert.strictEqual(
      EntityGeneratorHelper.ensureCoreImport('import { Column, Entity, Table } from "@lyra-js/core"\n', "Json"),
      'import { Column, Entity, Json, Table } from "@lyra-js/core"\n'
    )
    const already = 'import { Column, Entity, Json, Table } from "@lyra-js/core"\n'
    assert.strictEqual(EntityGeneratorHelper.ensureCoreImport(already, "Json"), already)
  })
})
