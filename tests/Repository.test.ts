import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { fakeDb, setupFakeDb, teardownFakeDb } from "./helpers/fakeDb.ts"

/**
 * Repository tests run without a database: `db.query` is replaced by a recorder (tests/helpers/fakeDb.ts).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let repo: any

before(async () => {
  await setupFakeDb()
  const { Repository } = await import("../src/orm/Repository.ts")
  const { Column, Table } = await import("../src/orm/decorator/index.ts")

  class Book {
    id: number = 0
    title: string = ""
    created_at: Date | null = null
    active: boolean = false
    // Not a column: must not be accepted as order_by
    helper = "not persisted"
  }
  // Decorators applied by hand (tests are compiled outside tsconfig's experimentalDecorators)
  Column({ type: "bigint", pk: true })(Book.prototype, "id")
  Column({ type: "varchar", size: 255 })(Book.prototype, "title")
  Column({ type: "timestamp" })(Book.prototype, "created_at")
  Column({ type: "bool" })(Book.prototype, "active")
  Table()(Book)

  class BookRepository extends Repository<Book> {
    constructor() {
      super(Book)
    }
  }

  repo = new BookRepository()
})

after(teardownFakeDb)

beforeEach(() => fakeDb.reset())

const calls = { get length() { return fakeDb.calls.length } }
const lastSql = () => fakeDb.lastSql()
const lastParams = () => fakeDb.lastParams()
const setRows = (rows: unknown[]) => { fakeDb.nextRows = rows }

describe("Repository pagination (unchanged behaviour)", () => {
  it("findAll() without options selects every row", async () => {
    await repo.findAll()
    assert.strictEqual(lastSql(), "SELECT * FROM `book`")
    assert.deepStrictEqual(lastParams(), [])
  })

  it("findAll(false) selects every row", async () => {
    await repo.findAll(false)
    assert.strictEqual(lastSql(), "SELECT * FROM `book`")
  })

  it("findAll({ page, perPage }) keeps the same LIMIT / OFFSET", async () => {
    await repo.findAll({ page: 3, perPage: 10 })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` LIMIT 10 OFFSET 20")
  })

  it("findBy(criteria, { page, perPage }) keeps the same SQL", async () => {
    await repo.findBy({ active: true }, { page: 2, perPage: 5 })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` WHERE `active` = ? LIMIT 5 OFFSET 5")
    assert.deepStrictEqual(lastParams(), [true])
  })

  it("findBy still requires a constraint", async () => {
    await assert.rejects(() => repo.findBy({}), /findBy requires at least one constraint/)
  })

  it("maps rows to entity instances", async () => {
    setRows([{ id: 1, title: "A" }])
    const result = await repo.findAll({ perPage: 1 })
    assert.strictEqual(result.length, 1)
    assert.strictEqual(result[0].constructor.name, "Book")
    assert.strictEqual(result[0].title, "A")
  })
})

describe("Repository pagination options", () => {
  it("accepts {} (no LIMIT, no ORDER BY)", async () => {
    await repo.findAll({})
    assert.strictEqual(lastSql(), "SELECT * FROM `book`")
  })

  it("perPage alone means page 1", async () => {
    await repo.findAll({ perPage: 20 })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` LIMIT 20 OFFSET 0")
  })

  it("accepts digit strings for page / perPage (query string values)", async () => {
    await repo.findAll({ page: "2", perPage: "10" })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` LIMIT 10 OFFSET 10")
  })

  it("refuses page without perPage", async () => {
    await assert.rejects(() => repo.findAll({ page: 2 }), /perPage is required/)
  })

  for (const [name, value] of [
    ["zero", 0],
    ["negative", -1],
    ["decimal", 1.5],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["SQL in a string", "10; DROP TABLE book"],
    ["numeric string with sign", "-5"],
    ["object", { toString: () => "10" }]
  ] as const) {
    it(`refuses a ${name} perPage`, async () => {
      await assert.rejects(() => repo.findAll({ perPage: value }), /perPage must be a positive integer/)
      assert.strictEqual(calls.length, 0)
    })

    it(`refuses a ${name} page`, async () => {
      await assert.rejects(() => repo.findBy({ active: true }, { page: value, perPage: 10 }), /page must be a positive integer/)
      assert.strictEqual(calls.length, 0)
    })
  }

  it("refuses non-object pagination", async () => {
    await assert.rejects(() => repo.findAll("LIMIT 1"), /must be an object or false/)
  })
})

describe("Repository ordering", () => {
  it("order_by alone sorts ASC, with id as tie-breaker", async () => {
    await repo.findAll({ order_by: "title" })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` ORDER BY `title` ASC, `id` ASC")
  })

  for (const [order, expected] of [
    ["asc", "ASC"],
    ["ASC", "ASC"],
    ["desc", "DESC"],
    ["DESC", "DESC"]
  ]) {
    it(`normalizes order "${order}" to ${expected}`, async () => {
      await repo.findAll({ order_by: "created_at", order })
      assert.strictEqual(lastSql(), `SELECT * FROM \`book\` ORDER BY \`created_at\` ${expected}, \`id\` ${expected}`)
    })
  }

  it("order without order_by sorts by id", async () => {
    await repo.findAll({ order: "desc" })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` ORDER BY `id` DESC")
  })

  it("order_by id has no tie-breaker", async () => {
    await repo.findAll({ order_by: "id", order: "asc" })
    assert.strictEqual(lastSql(), "SELECT * FROM `book` ORDER BY `id` ASC")
  })

  it("combines WHERE, ORDER BY and LIMIT in findBy", async () => {
    await repo.findBy({ active: true }, { page: 2, perPage: 10, order_by: "created_at", order: "DESC" })
    assert.strictEqual(
      lastSql(),
      "SELECT * FROM `book` WHERE `active` = ? ORDER BY `created_at` DESC, `id` DESC LIMIT 10 OFFSET 10"
    )
    assert.deepStrictEqual(lastParams(), [true])
  })

  for (const orderBy of [
    "unknown",
    "helper",
    "title; DROP TABLE book",
    "title`",
    "`title`",
    "TITLE",
    "book.title",
    "1",
    "",
    "constructor"
  ]) {
    it(`refuses order_by ${JSON.stringify(orderBy)} without querying`, async () => {
      await assert.rejects(() => repo.findAll({ order_by: orderBy }), /Invalid order_by .*not a column of entity Book/)
      assert.strictEqual(calls.length, 0)
    })
  }

  it("refuses a non-string order_by", async () => {
    await assert.rejects(() => repo.findAll({ order_by: ["title"] }), /Invalid order_by/)
  })

  for (const order of ["ascending", "ASC; DROP TABLE book", "", "random", 1]) {
    it(`refuses order ${JSON.stringify(order)}`, async () => {
      await assert.rejects(() => repo.findAll({ order_by: "title", order }), /Invalid order/)
      assert.strictEqual(calls.length, 0)
    })
  }
})

describe("Repository.count", () => {
  it("counts every row without criteria", async () => {
    setRows([{ count: 42 }])
    const total = await repo.count()
    assert.strictEqual(total, 42)
    assert.strictEqual(lastSql(), "SELECT COUNT(*) AS `count` FROM `book`")
    assert.deepStrictEqual(lastParams(), [])
  })

  it("counts every row with {}", async () => {
    setRows([{ count: 3 }])
    assert.strictEqual(await repo.count({}), 3)
    assert.strictEqual(lastSql(), "SELECT COUNT(*) AS `count` FROM `book`")
  })

  it("counts rows matching criteria (same WHERE as findBy)", async () => {
    setRows([{ count: 7 }])
    const active = await repo.count({ active: true, title: "A" })
    assert.strictEqual(active, 7)
    assert.strictEqual(lastSql(), "SELECT COUNT(*) AS `count` FROM `book` WHERE `active` = ? AND `title` = ?")
    assert.deepStrictEqual(lastParams(), [true, "A"])
  })

  it("returns a number when the driver answers a string (BIGINT as string)", async () => {
    setRows([{ count: "12" }])
    assert.strictEqual(await repo.count(), 12)
  })

  it("returns 0 when no row comes back", async () => {
    setRows([])
    assert.strictEqual(await repo.count(), 0)
  })

  it("refuses an invalid criteria key", async () => {
    await assert.rejects(() => repo.count({ "active = 1 OR 1": 1 }), /Invalid SQL identifier/)
    assert.strictEqual(calls.length, 0)
  })
})

describe("F13 / F21: save() inserts the values given", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let noteRepo: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let Note: any

  before(async () => {
    const { Repository } = await import("../src/orm/Repository.ts")
    const { Column, Table } = await import("../src/orm/decorator/index.ts")

    Note = class Note {
      id: number | null = null
      title: string = ""
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      content: any = undefined
      status: string | undefined = undefined // DB default applies when left unset
      archived_at: Date | null = null
    }
    Column({ type: "bigint", pk: true })(Note.prototype, "id")
    Column({ type: "varchar", size: 255 })(Note.prototype, "title")
    Column({ type: "json", nullable: true })(Note.prototype, "content")
    Column({ type: "varchar", size: 20, default: "draft" })(Note.prototype, "status")
    Column({ type: "timestamp", nullable: true })(Note.prototype, "archived_at")
    Table()(Note)

    noteRepo = new (class extends Repository<typeof Note> {
      constructor() {
        super(Note)
      }
    })()
  })

  const insertCall = () => fakeDb.calls.find((c) => c.sql.startsWith("INSERT"))!

  it("a JSON content is inserted as given (JSON-encoded, like the update), not replaced by {}", async () => {
    const note = Object.assign(new Note(), { title: "T", content: { blocks: [{ text: "hello" }] } })
    await noteRepo.save(note)
    const call = insertCall()
    assert.strictEqual(call.sql, "INSERT INTO `note` (`title`, `content`, `archived_at`) VALUES (?, ?, ?)")
    assert.deepStrictEqual(call.params, ["T", JSON.stringify({ blocks: [{ text: "hello" }] }), null])
  })

  it("a text column named content is inserted as given", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    class Page {
      id: number | null = null
      content: string = ""
    }
    const { Repository } = await import("../src/orm/Repository.ts")
    const { Column, Table } = await import("../src/orm/decorator/index.ts")
    Column({ type: "bigint", pk: true })(Page.prototype, "id")
    Column({ type: "longtext" })(Page.prototype, "content")
    Table()(Page)
    const pageRepo = new (class extends Repository<Page> {
      constructor() {
        super(Page)
      }
    })()

    await pageRepo.save(Object.assign(new Page(), { content: "<p>Body</p>" }))
    const call = insertCall()
    assert.strictEqual(call.sql, "INSERT INTO `page` (`content`) VALUES (?)")
    assert.deepStrictEqual(call.params, ["<p>Body</p>"])
  })

  it("a column left unset (undefined) is left out: the database applies its default / NULL", async () => {
    await noteRepo.save(Object.assign(new Note(), { title: "No content" }))
    const call = insertCall()
    assert.ok(!call.sql.includes("`content`"), call.sql)
    assert.ok(!call.sql.includes("`status`"), call.sql)
    assert.strictEqual(call.sql, "INSERT INTO `note` (`title`, `archived_at`) VALUES (?, ?)")
  })

  it("a column absent from the instance is left out", async () => {
    const note = Object.assign(new Note(), { title: "x" })
    delete note.content
    delete note.status
    await noteRepo.save(note)
    assert.strictEqual(insertCall().sql, "INSERT INTO `note` (`title`, `archived_at`) VALUES (?, ?)")
  })

  it("a column set to null is inserted as NULL (the developer's value), an empty string as ''", async () => {
    await noteRepo.save(Object.assign(new Note(), { title: "", content: null, status: "published" }))
    const call = insertCall()
    assert.strictEqual(call.sql, "INSERT INTO `note` (`title`, `content`, `status`, `archived_at`) VALUES (?, ?, ?, ?)")
    assert.deepStrictEqual(call.params, ["", null, "published", null])
  })

  it("the update branch is unchanged", async () => {
    await noteRepo.save(Object.assign(new Note(), { id: 5, title: "U", content: { a: 1 }, status: "x" }))
    const update = fakeDb.calls.find((c) => c.sql.startsWith("UPDATE"))!
    assert.strictEqual(update.sql, "UPDATE `note` SET `title` = ?, `content` = ?, `status` = ?, `archived_at` = ? WHERE id = ?")
    assert.deepStrictEqual(update.params, ["U", JSON.stringify({ a: 1 }), "x", null, 5])
  })
})

describe("F25: save() with a plain object", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let memberRepo: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let Member: any

  before(async () => {
    const { Repository } = await import("../src/orm/Repository.ts")
    const { Column, Table } = await import("../src/orm/decorator/index.ts")
    Member = class Member {
      id: number | null = null
      name: string = ""
      role: string = "ROLE_USER"
      is_active: boolean = false
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      prefs: any = null
    }
    Column({ type: "bigint", pk: true })(Member.prototype, "id")
    Column({ type: "varchar", size: 255 })(Member.prototype, "name")
    Column({ type: "varchar", size: 30 })(Member.prototype, "role")
    Column({ type: "bool" })(Member.prototype, "is_active")
    Column({ type: "json", nullable: true })(Member.prototype, "prefs")
    Table()(Member)
    memberRepo = new (class extends Repository<typeof Member> {
      constructor() {
        super(Member)
      }
    })()
  })

  const call = (verb: string) => fakeDb.calls.find((c) => c.sql.startsWith(verb))

  it("an insert from a plain object writes its columns (formatted like an entity)", async () => {
    await memberRepo.save({ name: "Ada", prefs: { theme: "dark" }, unknown_key: "ignored" })
    const insert = call("INSERT")!
    assert.strictEqual(insert.sql, "INSERT INTO `member` (`name`, `prefs`) VALUES (?, ?)")
    assert.deepStrictEqual(insert.params, ["Ada", JSON.stringify({ theme: "dark" })])
  })

  it("a partial update from a plain object writes only the given columns (no class defaults)", async () => {
    await memberRepo.save({ id: 5, name: "Grace" })
    const update = call("UPDATE")!
    assert.strictEqual(update.sql, "UPDATE `member` SET `name` = ? WHERE id = ?")
    assert.deepStrictEqual(update.params, ["Grace", 5])
  })

  it("an update with only an id sends no query and answers the row", async () => {
    setRows([{ id: 5, name: "Grace" }])
    const saved = await memberRepo.save({ id: 5 })
    assert.strictEqual(call("UPDATE"), undefined)
    assert.strictEqual(saved.name, "Grace")
  })

  it("an entity instance is saved as before (every own column property)", async () => {
    await memberRepo.save(Object.assign(new Member(), { id: 7, name: "Linus" }))
    const update = call("UPDATE")!
    assert.strictEqual(update.sql, "UPDATE `member` SET `name` = ?, `role` = ?, `is_active` = ?, `prefs` = ? WHERE id = ?")
    assert.deepStrictEqual(update.params, ["Linus", "ROLE_USER", false, null, 7])
  })

  it("a spread of a loaded entity ({ ...user, is_active: true }) updates", async () => {
    const loaded = Object.assign(new Member(), { id: 9, name: "Ken", role: "ROLE_USER", is_active: false, prefs: null })
    await memberRepo.save({ ...loaded, is_active: true })
    const update = call("UPDATE")!
    assert.strictEqual(update.sql, "UPDATE `member` SET `name` = ?, `role` = ?, `is_active` = ?, `prefs` = ? WHERE id = ?")
    assert.deepStrictEqual(update.params, ["Ken", "ROLE_USER", true, null, 9])
  })
})
