import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { fakeDb, setupFakeDb, teardownFakeDb } from "./helpers/fakeDb.ts"

/**
 * F22: QueryBuilder results. execute() keeps answering mysql2's [rows, fields]; fetch() / fetchOne() answer the rows.
 * Plus the where() fixes: IN (?) and IS NULL / IS NOT NULL without a parameter.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let QueryBuilder: Any

class Book {
  id = 0
  title = ""
  label() {
    return `#${this.id} ${this.title}`
  }
}

before(async () => {
  await setupFakeDb()
  QueryBuilder = (await import("../src/orm/QueryBuilder.ts")).QueryBuilder
})

after(teardownFakeDb)
beforeEach(() => fakeDb.reset())

const rows = [
  { id: 1, title: "A" },
  { id: 2, title: "B" }
]

describe("F22: fetch / fetchOne answer the rows", () => {
  it("fetch() after the builder answers the rows", async () => {
    fakeDb.nextRows = rows
    const result = await new QueryBuilder().selectFrom("book").where("title", "LIKE", "%A%").fetch()
    assert.deepStrictEqual(result, rows)
    assert.strictEqual(fakeDb.lastSql(), "SELECT * FROM `book` WHERE `title` LIKE ? ")
  })

  it("fetch() after raw() answers the rows", async () => {
    fakeDb.nextRows = rows
    const result = await new QueryBuilder().raw("SELECT * FROM book WHERE id IN (?)", [[1, 2]]).fetch()
    assert.deepStrictEqual(result, rows)
    assert.deepStrictEqual(fakeDb.lastParams(), [[1, 2]])
  })

  it("fetch() with an entity maps each row to an instance", async () => {
    fakeDb.nextRows = rows
    const result = await new QueryBuilder(Book).selectFrom("book").fetch()
    assert.strictEqual(result.length, 2)
    assert.ok(result[0] instanceof Book)
    assert.strictEqual(result[1].label(), "#2 B")
  })

  it("fetchOne() answers the first row, or null", async () => {
    fakeDb.nextRows = rows
    assert.deepStrictEqual(await new QueryBuilder().selectFrom("book").fetchOne(), rows[0])
    fakeDb.nextRows = []
    assert.strictEqual(await new QueryBuilder().selectFrom("book").fetchOne(), null)
  })

  it("fetchOne() with an entity answers an instance", async () => {
    fakeDb.nextRows = rows
    const book = await new QueryBuilder(Book).selectFrom("book").fetchOne()
    assert.ok(book instanceof Book)
    assert.strictEqual(book.title, "A")
  })

  it("fetch() after a write (no rows) answers []", async () => {
    fakeDb.nextRows = { affectedRows: 1 } as Any
    assert.deepStrictEqual(await new QueryBuilder().updateFrom("book").updateData({ title: "C" }).where("id", "=", 1).fetch(), [])
  })
})

describe("F22: execute() keeps its shape", () => {
  it("answers [rows, fields] (existing `const [rows] = await ...execute()` keeps working)", async () => {
    fakeDb.nextRows = rows
    const [result, fields] = await new QueryBuilder().raw("SELECT 1", []).execute()
    assert.deepStrictEqual(result, rows)
    assert.deepStrictEqual(fields, [])
  })

  it("with an entity, maps the rows inside the pair (not the pair itself)", async () => {
    fakeDb.nextRows = rows
    const [result] = await new QueryBuilder(Book).selectFrom("book").execute()
    assert.strictEqual(result.length, 2)
    assert.ok(result[0] instanceof Book)
    assert.strictEqual(result[0].title, "A")
  })
})

describe("where() fixes", () => {
  it("IN writes IN (?) with the list as one parameter", async () => {
    const { sql, params } = new QueryBuilder().selectFrom("book").where("id", "IN", [1, 2] as Any).getSqlQuery()
    assert.strictEqual(sql, "SELECT * FROM `book` WHERE `id` IN (?) ")
    assert.deepStrictEqual(params, [[1, 2]])
  })

  it("NOT IN writes NOT IN (?)", async () => {
    const { sql } = new QueryBuilder().selectFrom("book").where("id", "NOT IN", [1] as Any).getSqlQuery()
    assert.strictEqual(sql, "SELECT * FROM `book` WHERE `id` NOT IN (?) ")
  })

  it("IN with an empty list matches nothing, NOT IN with an empty list filters nothing", async () => {
    assert.strictEqual(new QueryBuilder().selectFrom("book").where("id", "IN", [] as Any).getSqlQuery().sql, "SELECT * FROM `book` WHERE 1 = 0 ")
    assert.strictEqual(new QueryBuilder().selectFrom("book").where("id", "NOT IN", [] as Any).getSqlQuery().sql, "SELECT * FROM `book` WHERE 1 = 1 ")
  })

  it("IS NULL / IS NOT NULL take no parameter", async () => {
    const q = new QueryBuilder().selectFrom("book").where("deleted_at", "IS NULL", null).andWhere("title", "IS NOT NULL", null).getSqlQuery()
    assert.strictEqual(q.sql, "SELECT * FROM `book` WHERE `deleted_at` IS NULL AND `title` IS NOT NULL ")
    assert.deepStrictEqual(q.params, [])
  })

  it("IS ? with null is unchanged (Thinknaps: .andWhere('deleted_at', 'IS', null))", async () => {
    const q = new QueryBuilder().selectFrom("book").where("title", "LIKE", "%a%").andWhere("deleted_at", "IS", null).getSqlQuery()
    assert.strictEqual(q.sql, "SELECT * FROM `book` WHERE `title` LIKE ? AND `deleted_at` IS ? ")
    assert.deepStrictEqual(q.params, ["%a%", null])
  })

  it("orWhere uses the same rules", async () => {
    const q = new QueryBuilder().selectFrom("book").where("id", "=", 1).orWhere("id", "IN", [2, 3] as Any).getSqlQuery()
    assert.strictEqual(q.sql, "SELECT * FROM `book` WHERE `id` = ? OR `id` IN (?) ")
    assert.deepStrictEqual(q.params, [1, [2, 3]])
  })
})
