import "reflect-metadata"

import { after, before, describe, it } from "node:test"
import * as assert from "node:assert"
import path from "node:path"

import mysql from "mysql2/promise"

import { primeAuthCacheBefore } from "./helpers/engines.ts"
import { enterTmpProject } from "./helpers/tmpProject.ts"

/**
 * F30 on real servers: raw rows answer the same JSON values on MariaDB (JSON stored as LONGTEXT, sent as text) and
 * MySQL 8 (native JSON). Skipped unless LYRA_TEST_DB_URLS lists servers (comma separated), e.g.
 *   LYRA_TEST_DB_URLS="mysql://root:test@127.0.0.1:33080,mysql://root:test@127.0.0.1:33114"
 * Each run creates and drops its own database (lyra_f30_<random>).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const urls = (process.env.LYRA_TEST_DB_URLS || "")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean)
const coreRoot = path.resolve(import.meta.dirname, "..")

let leave: () => void
let db: Any
let originalQuery: Any
let QueryBuilder: Any
let decodeJsonColumns: Any

class Book {
  id = 0
  metadata: unknown = null
  title = ""
}
class Author {
  id = 0
  metadata: unknown = null
}

primeAuthCacheBefore(urls)

if (urls.length > 0) {
  before(async () => {
    leave = enterTmpProject(path.join(coreRoot, "tests"))
    ;({ db } = await import("../src/orm/Database.ts"))
    originalQuery = db.query
    ;({ QueryBuilder } = await import("../src/orm/QueryBuilder.ts"))
    ;({ decodeJsonColumns } = await import("../src/orm/index.ts"))
    const { Column, Table } = await import("../src/orm/decorator/index.ts")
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
    leave?.()
  })
}

for (const url of urls) {
  describe(`F30 on ${url.replace(/\/\/[^@]*@/, "//")}`, () => {
    const database = `lyra_f30_${Math.random().toString(36).slice(2, 8)}`
    let pool: Any
    let version = ""

    before(async () => {
      const server = await mysql.createConnection(url)
      await server.query(`CREATE DATABASE \`${database}\``)
      await server.end()
      pool = mysql.createPool({
        uri: `${url.replace(/\/$/, "")}/${database}`,
        connectionLimit: 2,
        multipleStatements: true
      })
      ;[[{ version }]] = await pool.query("SELECT VERSION() AS version")
      await pool.query("CREATE TABLE book (id INT PRIMARY KEY, metadata JSON NULL, title LONGTEXT NOT NULL)")
      await pool.query("CREATE TABLE author (id INT PRIMARY KEY, metadata JSON NULL)")
      await pool.query(
        `INSERT INTO book VALUES (1, '{"a":1}', '[1]'), (2, '"text"', 'x'), (3, NULL, 'y'); INSERT INTO author VALUES (1, '[1,2]')`
      )
      db.query = (sql: string, params?: unknown[]) => pool.query(sql, params)
    })

    after(async () => {
      db.query = originalQuery
      await pool?.query(`DROP DATABASE \`${database}\``)
      await pool?.end()
    })

    it("fetch(): JSON columns decoded, stored JSON string read as the string, text columns untouched", async () => {
      const rows = await new QueryBuilder().raw("SELECT id, metadata, title FROM book ORDER BY id", []).fetch()
      assert.deepStrictEqual(rows, [
        { id: 1, metadata: { a: 1 }, title: "[1]" },
        { id: 2, metadata: "text", title: "x" },
        { id: 3, metadata: null, title: "y" }
      ])
    })

    it("aliased columns and tables, a join with two JSON columns of the same name", async () => {
      const row = await new QueryBuilder()
        .raw("SELECT b.metadata AS m, a.metadata AS am FROM book AS b JOIN author a ON a.id = b.id WHERE b.id = ?", [1])
        .fetchOne()
      assert.deepStrictEqual(row, { m: { a: 1 }, am: [1, 2] })
    })

    it("execute() and entity reads answer the same values", async () => {
      const [rows] = await new QueryBuilder().raw("SELECT metadata FROM book WHERE id = ?", [2]).execute()
      assert.deepStrictEqual(rows, [{ metadata: "text" }])
      const book = await new QueryBuilder(Book).raw("SELECT * FROM book WHERE id = ?", [1]).fetchOne()
      assert.ok(book instanceof Book)
      assert.deepStrictEqual(book.metadata, { a: 1 })
    })

    it("several result sets through decodeJsonColumns()", async () => {
      const [sets, fields] = await pool.query(
        "SELECT metadata FROM book WHERE id = 1; SELECT metadata AS m FROM author"
      )
      await decodeJsonColumns(sets, fields)
      assert.deepStrictEqual(sets, [[{ metadata: { a: 1 } }], [{ m: [1, 2] }]])
    })

    it("computed values are left to mysql2: JSON_EXTRACT decoded on MySQL and MariaDB (mysql2 >= 3.24)", async () => {
      const row = await new QueryBuilder()
        .raw("SELECT JSON_EXTRACT(metadata, '$.a') AS x FROM book WHERE id = 1", [])
        .fetchOne()
      // mysql2 reads MariaDB's extended metadata (format=json) since 3.24; before, MariaDB answered the text "1"
      assert.deepStrictEqual(row, { x: 1 })
      // JSON_UNQUOTE(JSON_EXTRACT(...)) is text on both
      const unquoted = await new QueryBuilder()
        .raw("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.a')) AS x FROM book WHERE id = 1", [])
        .fetchOne()
      assert.deepStrictEqual(unquoted, { x: "1" })
    })
  })
}

if (urls.length === 0) {
  describe("F30 on real servers", () => {
    it("skipped: set LYRA_TEST_DB_URLS to run raw JSON reads on MySQL / MariaDB", { skip: true }, () => {})
  })
}
