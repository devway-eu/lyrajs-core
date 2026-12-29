import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * F30: rows of raw queries (QueryBuilder without an entity class, decodeJsonColumns) decode JSON columns the way
 * entities do. MariaDB sends JSON as text (LONGTEXT, field type 252) with nothing marking it: the column is found from
 * the field's orgTable / orgName among the entities' `@Column({ type: "json" })`. MySQL 8 sends native JSON (0xf5),
 * already decoded by mysql2: left alone. Field packets below are the ones MariaDB 11.4 / MySQL 8.0 really send.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const coreRoot = path.resolve(import.meta.dirname, "..")
const coreUrl = (file: string) => JSON.stringify(pathToFileURL(path.join(coreRoot, "src", file)).href)

let leave: () => void
let project = ""
let db: Any
let originalQuery: Any
let logger: Any
let originalWarn: Any
let QueryBuilder: Any
let decodeJsonColumns: Any
let hydrateEntity: Any
let Column: Any
let Table: Any
let warnings: string[] = []
let next: { rows: unknown; fields: unknown } = { rows: [], fields: [] }
const g = globalThis as Any

const MARIA_TEXT = 252
const NATIVE = 245
/** A table column as MariaDB / MySQL describe it */
const col = (orgTable: string, orgName: string, columnType: number, name = orgName, table = orgTable) => ({
  name,
  orgName,
  table,
  orgTable,
  db: "lyra",
  columnType,
  type: columnType
})
/** A computed value (JSON_EXTRACT, COALESCE...): no table, no orgName */
const computed = (name: string, columnType: number) => ({
  name,
  orgName: "",
  table: "",
  orgTable: "",
  db: "",
  columnType,
  type: columnType
})

const raw = () => new QueryBuilder().raw("SELECT ...", [])

class Book {
  id = 0
  metadata: unknown = null
  title = ""
}
class Author {
  id = 0
  metadata: unknown = null
}

before(async () => {
  leave = enterTmpProject(path.join(coreRoot, "tests"))
  project = process.cwd()
  // The fallback folder, set in database.yaml; src/entity (the default) must then not be read
  fs.appendFileSync(path.join(project, "config", "database.yaml"), '  entity_dir: "app/models"\n')
  fs.mkdirSync(path.join(project, "app", "models"), { recursive: true })
  fs.writeFileSync(
    path.join(project, "app", "models", "LateThing.ts"),
    `import { Column, Table } from ${coreUrl("orm/decorator/index.ts")}
globalThis.__lateThingLoads = (globalThis.__lateThingLoads ?? 0) + 1
export class LateThing { id = 0; payload = null }
Column({ type: "json", nullable: true })(LateThing.prototype, "payload")
Table()(LateThing)
`
  )
  fs.mkdirSync(path.join(project, "src", "entity"), { recursive: true })
  fs.writeFileSync(
    path.join(project, "src", "entity", "Ignored.ts"),
    "globalThis.__ignoredLoads = 1\nexport class Ignored {}\n"
  )
  ;({ db } = await import("../src/orm/Database.ts"))
  originalQuery = db.query
  db.query = async () => [next.rows, next.fields]
  ;({ logger } = await import("../src/logger/index.ts"))
  originalWarn = logger.warn
  logger.warn = (message: string) => warnings.push(String(message))
  ;({ QueryBuilder } = await import("../src/orm/QueryBuilder.ts"))
  ;({ decodeJsonColumns } = await import("../src/orm/index.ts"))
  ;({ hydrateEntity } = await import("../src/orm/Hydrator.ts"))
  ;({ Column, Table } = await import("../src/orm/decorator/index.ts"))

  Column({ type: "bigint", pk: true })(Book.prototype, "id")
  Column({ type: "json", nullable: true })(Book.prototype, "metadata")
  Column({ type: "longtext" })(Book.prototype, "title")
  Table()(Book)
  Column({ type: "bigint", pk: true })(Author.prototype, "id")
  Column({ type: "json", nullable: true })(Author.prototype, "metadata")
  Table()(Author)
})

after(async () => {
  if (db) {
    db.query = originalQuery
    await db.end()
  }
  if (logger) logger.warn = originalWarn
  leave?.()
})

beforeEach(() => {
  warnings = []
})

// First: nothing has asked for the fallback folder yet in this process
describe("F30: entities not imported yet: the entity folder is loaded once, lazily", () => {
  it("is not read before a query needs it", () => {
    assert.strictEqual(g.__lateThingLoads, undefined)
  })

  it("an unknown table's text field loads the configured folder (database.yaml entity_dir), then decodes", async () => {
    next = { rows: [{ payload: '{"a":1}' }], fields: [col("latething", "payload", MARIA_TEXT)] }
    assert.deepStrictEqual(await raw().fetch(), [{ payload: { a: 1 } }])
    assert.strictEqual(g.__lateThingLoads, 1)
    assert.strictEqual(g.__ignoredLoads, undefined, "src/entity read although entity_dir is set")
  })

  it("is not loaded again, even for a table no entity declares", async () => {
    next = { rows: [{ v: '{"a":1}' }], fields: [col("migrations", "v", MARIA_TEXT)] }
    assert.deepStrictEqual(await raw().fetch(), [{ v: '{"a":1}' }])
    assert.strictEqual(g.__lateThingLoads, 1)
  })
})

describe("F30: raw rows decode JSON columns on MariaDB", () => {
  it("fetch(): a JSON column sent as text is parsed; other columns are left alone", async () => {
    next = {
      rows: [
        { id: 1, metadata: '{"a":1}', title: "[1]" },
        { id: 3, metadata: null, title: "x" }
      ],
      fields: [col("book", "id", 3), col("book", "metadata", MARIA_TEXT), col("book", "title", MARIA_TEXT)]
    }
    assert.deepStrictEqual(await raw().fetch(), [
      { id: 1, metadata: { a: 1 }, title: "[1]" },
      { id: 3, metadata: null, title: "x" }
    ])
  })

  it("a stored JSON string comes back as the string; parsed once only", async () => {
    next = {
      rows: [{ metadata: '"text"' }, { metadata: '"{\\"a\\":1}"' }],
      fields: [col("book", "metadata", MARIA_TEXT)]
    }
    assert.deepStrictEqual(await raw().fetch(), [{ metadata: "text" }, { metadata: '{"a":1}' }])
  })

  it("column and table aliases: keyed by the alias, found by orgTable / orgName (a join with two JSON columns)", async () => {
    next = {
      rows: [{ m: '{"a":1}', am: "[1,2]" }],
      fields: [col("book", "metadata", MARIA_TEXT, "m", "b"), col("author", "metadata", MARIA_TEXT, "am", "a")]
    }
    assert.deepStrictEqual(await raw().fetch(), [{ m: { a: 1 }, am: [1, 2] }])
  })

  it("two fields of the same name: the last one decides, as in mysql2's row object", async () => {
    // SELECT b.metadata, l.metadata: the row holds l.metadata (no entity declares it as JSON)
    next = {
      rows: [{ metadata: '{"a":1}' }],
      fields: [col("book", "metadata", MARIA_TEXT), col("label", "metadata", MARIA_TEXT)]
    }
    assert.deepStrictEqual(await raw().fetch(), [{ metadata: '{"a":1}' }])
    next = {
      rows: [{ metadata: '{"a":1}' }],
      fields: [col("label", "metadata", MARIA_TEXT), col("book", "metadata", MARIA_TEXT)]
    }
    assert.deepStrictEqual(await raw().fetch(), [{ metadata: { a: 1 } }])
  })

  it("table names match whatever their case (lower_case_table_names)", async () => {
    next = { rows: [{ metadata: "[1]" }], fields: [col("Book", "metadata", MARIA_TEXT)] }
    assert.deepStrictEqual(await raw().fetch(), [{ metadata: [1] }])
  })

  it("computed values (JSON_EXTRACT, COALESCE: no orgName) are left alone", async () => {
    next = { rows: [{ x: "1", y: '{"a":1}' }], fields: [computed("x", 251), computed("y", 251)] }
    assert.deepStrictEqual(await raw().fetch(), [{ x: "1", y: '{"a":1}' }])
  })

  it("a string that isn't valid JSON is kept, with one warning per column", async () => {
    next = { rows: [{ metadata: "not json" }, { metadata: "{bad" }], fields: [col("author", "metadata", MARIA_TEXT)] }
    assert.deepStrictEqual(await raw().fetch(), [{ metadata: "not json" }, { metadata: "{bad" }])
    await raw().fetch()
    assert.strictEqual(warnings.length, 1, warnings.join("\n"))
    assert.match(warnings[0], /author\.metadata/)
    // Same rule, same warning set as entities: hydrating an Author with that value doesn't warn again
    hydrateEntity(Author, { metadata: "nope" }, [col("author", "metadata", MARIA_TEXT)])
    assert.strictEqual(warnings.length, 1)
  })

  it("execute() answers [rows, fields] with the rows decoded; fetchOne() too", async () => {
    const fields = [col("book", "metadata", MARIA_TEXT)]
    next = { rows: [{ metadata: '{"a":1}' }], fields }
    const [rows, answeredFields] = await raw().execute()
    assert.deepStrictEqual(rows, [{ metadata: { a: 1 } }])
    assert.strictEqual(answeredFields, fields)
    next = { rows: [{ metadata: '{"a":2}' }], fields }
    assert.deepStrictEqual(await raw().fetchOne(), { metadata: { a: 2 } })
  })

  it("a write result is left alone", async () => {
    const header = { affectedRows: 1, insertId: 4 }
    next = { rows: header, fields: undefined }
    const [result] = await raw().execute()
    assert.strictEqual(result, header)
  })

  it("several result sets (multiple statements, CALL): each decoded with its own fields", async () => {
    next = {
      rows: [[{ metadata: '{"a":1}' }], [{ m: "[2]" }], { affectedRows: 0 }],
      fields: [[col("book", "metadata", MARIA_TEXT)], [col("author", "metadata", MARIA_TEXT, "m")], undefined]
    }
    const [sets] = await raw().execute()
    assert.deepStrictEqual(sets, [[{ metadata: { a: 1 } }], [{ m: [2] }], { affectedRows: 0 }])
  })

  it("an entity declared after a first lookup is found", async () => {
    class Late2 {
      settings: unknown = null
    }
    next = { rows: [{ settings: "{}" }], fields: [col("late2", "settings", MARIA_TEXT)] }
    assert.deepStrictEqual(await raw().fetch(), [{ settings: "{}" }])
    Column({ type: "json" })(Late2.prototype, "settings")
    Table()(Late2)
    assert.deepStrictEqual(await raw().fetch(), [{ settings: {} }])
  })

  it("decodeJsonColumns() is exported for rows read with db.query", async () => {
    const rows = [{ metadata: '{"a":1}' }]
    const answered = await decodeJsonColumns(rows, [col("book", "metadata", MARIA_TEXT)])
    assert.strictEqual(answered, rows)
    assert.deepStrictEqual(rows, [{ metadata: { a: 1 } }])
  })
})

describe("F30: MySQL 8 rows stay exactly as mysql2 gives them", () => {
  it("native JSON fields (0xf5) are not touched, strings included (a stored JSON string)", async () => {
    const rows = [{ metadata: { a: 1 }, m: "text", s: '{"looks":"like json"}' }]
    next = {
      rows,
      fields: [
        col("book", "metadata", NATIVE),
        col("book", "metadata", NATIVE, "m"),
        col("author", "metadata", NATIVE, "s")
      ]
    }
    assert.deepStrictEqual(await raw().fetch(), [{ metadata: { a: 1 }, m: "text", s: '{"looks":"like json"}' }])
    assert.strictEqual(warnings.length, 0)
  })

  it("entities keep the same rule (native JSON string kept, MariaDB text parsed)", () => {
    assert.strictEqual(hydrateEntity(Book, { metadata: "text" }, [col("book", "metadata", NATIVE)]).metadata, "text")
    assert.deepStrictEqual(
      hydrateEntity(Book, { metadata: '"text"' }, [col("book", "metadata", MARIA_TEXT)]).metadata,
      "text"
    )
  })
})
