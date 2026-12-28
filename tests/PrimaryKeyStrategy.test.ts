import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { fakeDb, setupFakeDb, teardownFakeDb } from "./helpers/fakeDb.ts"

/**
 * F26: insert / update / save decided by the primary key strategy (@Column({ generated })).
 * - "increment" (integer keys by default): today's rule, an id means update
 * - "uuid": an id generated on insert
 * - assigned (false, and non-integer keys by default): the app sets the id
 * save() with an id on a non-increment key: UPDATE by id, INSERT if nothing matched; a primary-key clash after
 * that (FOUND_ROWS off, or a concurrent insert) means the row exists: one more UPDATE, never a loop. A clash on
 * another unique key is the app's error, thrown as is.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let Repository: Any
let Column: Any
let Table: Any
let EntitySchemaBuilder: Any

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

before(async () => {
  await setupFakeDb()
  ;({ Repository } = await import("../src/orm/Repository.ts"))
  ;({ Column, Table } = await import("../src/orm/decorator/index.ts"))
  ;({ EntitySchemaBuilder } = await import("../src/orm/migration/builder/EntitySchemaBuilder.ts"))
})

after(teardownFakeDb)
beforeEach(() => fakeDb.reset())

let entityCount = 0
/** An entity class and its repository; `pk` is the id column's @Column config */
const make = (pk: Any) => {
  const name = `Thing${++entityCount}`
  const Cls = { [name]: class { id: Any = null; label: string | undefined = undefined } }[name]
  Column(pk)(Cls.prototype, "id")
  Column({ type: "varchar", size: 50, unique: true })(Cls.prototype, "label")
  Table()(Cls)
  const repo = new (class extends Repository<Any> {
    constructor() {
      super(Cls)
    }
  })()
  return { Cls, repo, table: name.toLowerCase() }
}

const dup = (key: string) => Object.assign(new Error(`Duplicate entry 'x' for key '${key}'`), { code: "ER_DUP_ENTRY", errno: 1062 })
const verbs = () => fakeDb.calls.map((c) => c.sql.split(" ")[0])

/** Scripted database: UPDATE matches `matched` rows (a list, one per call), INSERT throws `insertError` if set */
const script = (options: { matched?: number[]; insertError?: Error; row?: Any }) => {
  const matched = [...(options.matched ?? [])]
  fakeDb.handler = (sql) => {
    if (sql.startsWith("UPDATE")) return { affectedRows: matched.length ? matched.shift() : 0 }
    if (sql.startsWith("INSERT")) {
      if (options.insertError) throw options.insertError
      return { affectedRows: 1, insertId: 0 }
    }
    if (sql.startsWith("SELECT")) return options.row ? [options.row] : []
    return undefined
  }
}

describe('"increment" (integer keys): unchanged', () => {
  it("save() without an id inserts (no id column) and loads the row by insertId", async () => {
    const { repo, table } = make({ type: "bigint", pk: true })
    fakeDb.handler = (sql) => (sql.startsWith("INSERT") ? { insertId: 7 } : sql.startsWith("SELECT") ? [{ id: 7, label: "a" }] : undefined)
    const saved = await repo.save({ label: "a" })
    assert.strictEqual(fakeDb.calls[0].sql, `INSERT INTO \`${table}\` (\`label\`) VALUES (?)`)
    assert.deepStrictEqual(fakeDb.calls[1].params, [7])
    assert.strictEqual(saved.id, 7)
  })

  it("save() with an id updates", async () => {
    const { repo, table } = make({ type: "bigint", pk: true })
    await repo.save({ id: 3, label: "b" })
    assert.strictEqual(fakeDb.calls[0].sql, `UPDATE \`${table}\` SET \`label\` = ? WHERE id = ?`)
    assert.ok(!verbs().includes("INSERT"))
  })

  it("insert() with an explicit id writes it (fixtures)", async () => {
    const { repo, table } = make({ type: "bigint", pk: true })
    fakeDb.handler = (sql) => (sql.startsWith("INSERT") ? { insertId: 42 } : undefined)
    await repo.insert({ id: 42, label: "c" })
    assert.strictEqual(fakeDb.calls[0].sql, `INSERT INTO \`${table}\` (\`id\`, \`label\`) VALUES (?, ?)`)
    assert.deepStrictEqual(fakeDb.calls[0].params, [42, "c"])
    assert.deepStrictEqual(fakeDb.calls[1].params, [42])
  })

  it("an entity without a declared primary key keeps today's rule", async () => {
    const Cls = class Loose { id: Any = null; label: string = "" }
    Column({ type: "varchar", size: 50 })(Cls.prototype, "label")
    Table()(Cls)
    const repo = new (class extends Repository<Any> {
      constructor() {
        super(Cls)
      }
    })()
    await repo.save({ id: 5, label: "x" })
    assert.strictEqual(verbs()[0], "UPDATE")
  })
})

describe("update()", () => {
  it("updates by id and answers the row, or null when no row has that id", async () => {
    const { repo, table } = make({ type: "bigint", pk: true })
    script({ matched: [1], row: { id: 3, label: "d" } })
    assert.strictEqual((await repo.update({ id: 3, label: "d" })).label, "d")
    assert.strictEqual(fakeDb.calls[0].sql, `UPDATE \`${table}\` SET \`label\` = ? WHERE id = ?`)
    fakeDb.reset()
    script({ matched: [0] })
    assert.strictEqual(await repo.update({ id: 999, label: "d" }), null)
    assert.ok(!verbs().includes("INSERT"))
  })

  it("refuses an entity without an id", async () => {
    const { repo } = make({ type: "bigint", pk: true })
    await assert.rejects(() => repo.update({ label: "x" }), /update\(\) needs the id/)
    assert.deepStrictEqual(fakeDb.calls, [])
  })
})

describe('"uuid"', () => {
  it("save() without an id inserts with a generated UUID and loads that row", async () => {
    const { repo, table } = make({ type: "char", size: 36, pk: true, generated: "uuid" })
    script({ row: { id: "ok", label: "e" } })
    await repo.save({ label: "e" })
    const insert = fakeDb.calls[0]
    assert.strictEqual(insert.sql, `INSERT INTO \`${table}\` (\`id\`, \`label\`) VALUES (?, ?)`)
    assert.match(String(insert.params[0]), UUID_V4)
    assert.deepStrictEqual(fakeDb.calls[1].params, [insert.params[0]])
  })

  it("insert() generates the id too, and keeps one that is given", async () => {
    const { repo } = make({ type: "char", size: 36, pk: true, generated: "uuid" })
    script({})
    await repo.insert({ label: "f" })
    assert.match(String(fakeDb.calls[0].params[0]), UUID_V4)
    fakeDb.reset()
    script({})
    await repo.insert({ id: "11111111-1111-4111-8111-111111111111", label: "g" })
    assert.strictEqual(fakeDb.calls[0].params[0], "11111111-1111-4111-8111-111111111111")
  })
})

describe("assigned keys (non-integer by default, or generated: false)", () => {
  it("save() / insert() without an id are refused with a clear error", async () => {
    const { repo } = make({ type: "varchar", size: 20, pk: true })
    await assert.rejects(() => repo.save({ label: "h" }), /primary key.*assigned by the app.*generated: "uuid"/)
    await assert.rejects(() => repo.insert({ label: "h" }), /primary key.*assigned by the app/)
    assert.deepStrictEqual(fakeDb.calls, [])
  })

  it("an integer key with generated: false is assigned too", async () => {
    const { repo } = make({ type: "bigint", pk: true, generated: false })
    await assert.rejects(() => repo.save({ label: "i" }), /assigned by the app/)
  })
})

describe("save() with an id on a non-increment key: UPDATE by id, INSERT if nothing matched", () => {
  for (const [label, pk] of [
    ["uuid", { type: "char", size: 36, pk: true, generated: "uuid" }],
    ["assigned", { type: "varchar", size: 20, pk: true }]
  ] as const) {
    it(`${label}: an existing row is updated (one query, no INSERT)`, async () => {
      const { repo } = make(pk)
      script({ matched: [1], row: { id: "k1", label: "j" } })
      const saved = await repo.save({ id: "k1", label: "j" })
      assert.deepStrictEqual(verbs(), ["UPDATE", "SELECT"])
      assert.strictEqual(saved.label, "j")
    })

    it(`${label}: a new row is inserted after an UPDATE that matched nothing`, async () => {
      const { repo, table } = make(pk)
      script({ matched: [0], row: { id: "k2", label: "k" } })
      await repo.save({ id: "k2", label: "k" })
      assert.deepStrictEqual(verbs(), ["UPDATE", "INSERT", "SELECT"])
      assert.strictEqual(fakeDb.calls[1].sql, `INSERT INTO \`${table}\` (\`id\`, \`label\`) VALUES (?, ?)`)
      assert.deepStrictEqual(fakeDb.calls[1].params, ["k2", "k"])
    })
  }

  it("FOUND_ROWS off (identical values report 0 rows): the primary-key clash means the row exists, one more UPDATE", async () => {
    const { repo } = make({ type: "varchar", size: 20, pk: true })
    script({ matched: [0, 0], insertError: dup("PRIMARY"), row: { id: "k3", label: "same" } })
    const saved = await repo.save({ id: "k3", label: "same" })
    assert.deepStrictEqual(verbs(), ["UPDATE", "INSERT", "UPDATE", "SELECT"])
    assert.strictEqual(saved.label, "same")
  })

  it("MySQL 8's key name (table.PRIMARY) is recognized too", async () => {
    const { repo, table } = make({ type: "varchar", size: 20, pk: true })
    script({ matched: [0, 1], insertError: dup(`${table}.PRIMARY`), row: { id: "k4" } })
    await repo.save({ id: "k4", label: "x" })
    assert.deepStrictEqual(verbs(), ["UPDATE", "INSERT", "UPDATE", "SELECT"])
  })

  it("never loops: a second clash is not retried", async () => {
    const { repo } = make({ type: "varchar", size: 20, pk: true })
    script({ matched: [0, 0], insertError: dup("PRIMARY"), row: null })
    const saved = await repo.save({ id: "k5", label: "x" })
    assert.deepStrictEqual(verbs(), ["UPDATE", "INSERT", "UPDATE", "SELECT"])
    assert.strictEqual(saved, null)
  })

  it("a clash on another unique key is the app's error, thrown as is (no retry)", async () => {
    const { repo, table } = make({ type: "varchar", size: 20, pk: true })
    const error = dup(`${table}.idx_${table}_label`)
    script({ matched: [0], insertError: error })
    await assert.rejects(() => repo.save({ id: "k6", label: "taken" }), (e: Any) => e === error)
    assert.deepStrictEqual(verbs(), ["UPDATE", "INSERT"])
  })

  it("only an id: INSERT the id, an existing row (primary-key clash) is answered as is", async () => {
    const { repo, table } = make({ type: "varchar", size: 20, pk: true })
    script({ insertError: dup("PRIMARY"), row: { id: "k7", label: "kept" } })
    const saved = await repo.save({ id: "k7" })
    assert.strictEqual(fakeDb.calls[0].sql, `INSERT INTO \`${table}\` (\`id\`) VALUES (?)`)
    assert.deepStrictEqual(verbs(), ["INSERT", "SELECT"])
    assert.strictEqual(saved.label, "kept")
  })
})

describe("migrations: AUTO_INCREMENT only for the increment strategy; uuid checked", () => {
  const build = (pk: Any) => {
    const Cls = { [`Key${++entityCount}`]: class {} }[`Key${entityCount}`]
    Column(pk)(Cls.prototype, "id")
    Table()(Cls)
    return (new EntitySchemaBuilder() as Any).buildTableDefinition(Cls).columns[0]
  }

  it("integer keys auto-increment by default; generated: false doesn't", () => {
    assert.strictEqual(build({ type: "bigint", pk: true }).autoIncrement, true)
    assert.strictEqual(build({ type: "bigint", pk: true, generated: false }).autoIncrement, false)
  })

  it("non-integer keys never auto-increment", () => {
    assert.strictEqual(build({ type: "varchar", size: 20, pk: true }).autoIncrement, false)
    assert.strictEqual(build({ type: "char", size: 36, pk: true, generated: "uuid" }).autoIncrement, false)
  })

  it("invalid strategies are refused, naming the entity", () => {
    assert.throws(() => build({ type: "int", pk: true, generated: "uuid" }), /Key\d+\.id.*"uuid".*char \/ varchar.*36/)
    assert.throws(() => build({ type: "char", size: 20, pk: true, generated: "uuid" }), /Key\d+\.id.*36/)
    assert.throws(() => build({ type: "varchar", size: 36, pk: true, generated: "increment" }), /Key\d+\.id.*"increment".*integer/)
    assert.throws(() => build({ type: "varchar", size: 36, generated: "uuid" }), /Key\d+\.id.*primary key/)
  })
})
