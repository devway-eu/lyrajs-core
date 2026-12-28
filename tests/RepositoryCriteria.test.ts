import "reflect-metadata"

import { after, before, beforeEach, describe, it } from "node:test"
import * as assert from "node:assert"

import { fakeDb, setupFakeDb, teardownFakeDb } from "./helpers/fakeDb.ts"

/**
 * I7 / F23: query operators in findBy / findOneBy / count criteria.
 * A plain null / undefined matches nothing (1 = 0): a missing value must never widen a query.
 * IS NULL / IS NOT NULL are opt-in: { $eq: null } / { $ne: null }.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let repo: Any

before(async () => {
  await setupFakeDb()
  const { Repository } = await import("../src/orm/Repository.ts")
  class Post {
    id = 0
  }
  Reflect.defineMetadata("entity:table", "post", Post)
  class PostRepository extends Repository<Post> {
    constructor() {
      super(Post)
    }
  }
  repo = new PostRepository()
})

after(teardownFakeDb)
beforeEach(() => fakeDb.reset())

/** WHERE clause and parameters of the last query */
const where = () => {
  const sql = fakeDb.lastSql() as string
  const match = sql.match(/ WHERE (.*?)( LIMIT \d+.*)?$/)
  return { clause: match ? match[1] : null, params: fakeDb.lastParams() }
}

const findByWhere = async (criteria: Any) => {
  await repo.findBy(criteria)
  return where()
}

describe("plain values (unchanged)", () => {
  it("equality, AND-joined", async () => {
    assert.deepStrictEqual(await findByWhere({ owner: 3, status: "draft" }), {
      clause: "`owner` = ? AND `status` = ?",
      params: [3, "draft"]
    })
  })

  it("Date and Buffer values are values, not operator objects", async () => {
    const date = new Date("2026-01-01T00:00:00Z")
    const buffer = Buffer.from("ab")
    assert.deepStrictEqual(await findByWhere({ created_at: date, hash: buffer }), {
      clause: "`created_at` = ? AND `hash` = ?",
      params: [date, buffer]
    })
  })
})

describe("null / undefined: a missing value matches nothing", () => {
  it("a plain null is 1 = 0 (not IS NULL)", async () => {
    assert.deepStrictEqual(await findByWhere({ token: null }), { clause: "1 = 0", params: [] })
  })

  it("a plain undefined is 1 = 0", async () => {
    assert.deepStrictEqual(await findByWhere({ token: undefined }), { clause: "1 = 0", params: [] })
  })

  it("findOneBy({ identifier: undefined }) (value read from a token) matches nothing", async () => {
    fakeDb.nextRows = []
    const decoded: Any = {}
    const found = await repo.findOneBy({ identifier: decoded.sessionId, is_active: true })
    assert.strictEqual(found, null)
    assert.strictEqual(fakeDb.lastSql(), "SELECT * FROM `post` WHERE 1 = 0 AND `is_active` = ? LIMIT 1")
    assert.deepStrictEqual(fakeDb.lastParams(), [true])
  })

  it("{ $eq: null } is IS NULL, { $ne: null } is IS NOT NULL (opt-in)", async () => {
    assert.deepStrictEqual(await findByWhere({ deleted_at: { $eq: null } }), { clause: "`deleted_at` IS NULL", params: [] })
    assert.deepStrictEqual(await findByWhere({ deleted_at: { $ne: null } }), { clause: "`deleted_at` IS NOT NULL", params: [] })
  })

  it("{ $eq: undefined } / { $ne: undefined } match nothing (a missing variable, not an explicit null)", async () => {
    assert.deepStrictEqual(await findByWhere({ token: { $eq: undefined } }), { clause: "1 = 0", params: [] })
    assert.deepStrictEqual(await findByWhere({ token: { $ne: undefined } }), { clause: "1 = 0", params: [] })
  })

  for (const op of ["$gt", "$gte", "$lt", "$lte", "$like", "$notLike", "$in", "$nin"]) {
    it(`${op} with null / undefined matches nothing`, async () => {
      assert.deepStrictEqual(await findByWhere({ col: { [op]: null } }), { clause: "1 = 0", params: [] })
      assert.deepStrictEqual(await findByWhere({ col: { [op]: undefined } }), { clause: "1 = 0", params: [] })
    })
  }
})

describe("operators", () => {
  for (const [op, sql] of [
    ["$eq", "="],
    ["$ne", "!="],
    ["$gt", ">"],
    ["$gte", ">="],
    ["$lt", "<"],
    ["$lte", "<="],
    ["$like", "LIKE"],
    ["$notLike", "NOT LIKE"]
  ]) {
    it(`${op} → ${sql}`, async () => {
      assert.deepStrictEqual(await findByWhere({ col: { [op]: "v" } }), { clause: `\`col\` ${sql} ?`, params: ["v"] })
    })
  }

  it("$in → IN (?) with the list as one parameter (F23)", async () => {
    assert.deepStrictEqual(await findByWhere({ id: { $in: [1, 2, 3] } }), { clause: "`id` IN (?)", params: [[1, 2, 3]] })
  })

  it("$nin → NOT IN (?)", async () => {
    assert.deepStrictEqual(await findByWhere({ id: { $nin: [4, 5] } }), { clause: "`id` NOT IN (?)", params: [[4, 5]] })
  })

  it("$in: [] matches nothing, $nin: [] filters nothing", async () => {
    assert.deepStrictEqual(await findByWhere({ id: { $in: [] } }), { clause: "1 = 0", params: [] })
    assert.deepStrictEqual(await findByWhere({ id: { $nin: [] } }), { clause: "1 = 1", params: [] })
  })

  it("several operators on one key are AND-joined in parentheses", async () => {
    assert.deepStrictEqual(await findByWhere({ score: { $gte: 1, $lt: 10 } }), {
      clause: "(`score` >= ? AND `score` < ?)",
      params: [1, 10]
    })
  })

  it("$or of criteria objects, mixed with plain keys", async () => {
    assert.deepStrictEqual(
      await findByWhere({ deleted_at: { $eq: null }, $or: [{ owner: 3 }, { visibility: "public", status: { $ne: "draft" } }] }),
      {
        clause: "`deleted_at` IS NULL AND (`owner` = ? OR (`visibility` = ? AND `status` != ?))",
        params: [3, "public", "draft"]
      }
    )
  })

  it("$and and nested $or", async () => {
    assert.deepStrictEqual(await findByWhere({ $and: [{ a: 1 }, { $or: [{ b: 2 }, { c: { $in: [3] } }] }] }), {
      clause: "(`a` = ? AND (`b` = ? OR `c` IN (?)))",
      params: [1, 2, [3]]
    })
  })

  it("$or: [] matches nothing, $and: [] filters nothing", async () => {
    assert.deepStrictEqual(await findByWhere({ $or: [] }), { clause: "1 = 0", params: [] })
    assert.deepStrictEqual(await findByWhere({ $and: [] }), { clause: "1 = 1", params: [] })
  })

  it("parameters follow the order of the clause", async () => {
    const { params } = await findByWhere({ a: { $gt: 1 }, $or: [{ b: 2 }, { c: 3 }], d: { $like: "%x%" } })
    assert.deepStrictEqual(params, [1, 2, 3, "%x%"])
  })
})

describe("refusals (thrown before any query)", () => {
  for (const [name, criteria, message] of [
    ["an unknown operator", { col: { $regex: "x" } }, /Unknown operator "\$regex"/],
    ["an unknown top-level operator", { $nor: [{ a: 1 }] }, /Unknown operator "\$nor"/],
    ["operators mixed with plain keys", { col: { $gt: 1, other: 2 } }, /mixes operators and plain keys/],
    ["a plain object as a value", { settings: { theme: "dark" } }, /plain object/],
    ["an empty object as a value", { settings: {} }, /plain object/],
    ["an array as a plain value", { id: [1, 2] }, /use \{ \$in/],
    ["$in with a non-array", { id: { $in: 5 } }, /\$in expects an array/],
    ["$or with a non-array", { $or: { a: 1 } }, /\$or expects an array/],
    ["$or with a non-object item", { $or: [1] }, /\$or expects an array of criteria objects/],
    ["a function as a value", { col: () => 1 }, /function/],
    ["an invalid identifier", { "a = 1 OR 1": 1 }, /Invalid SQL identifier/]
  ] as const) {
    it(`refuses ${name}`, async () => {
      await assert.rejects(() => repo.findBy(criteria), message)
      assert.strictEqual(fakeDb.calls.length, 0)
    })
  }
})

describe("findOneBy and count share the criteria", () => {
  it("findOneBy with operators", async () => {
    fakeDb.nextRows = [{ id: 9 }]
    const found = await repo.findOneBy({ id: { $in: [9, 10] }, deleted_at: { $eq: null } })
    assert.strictEqual(found.id, 9)
    assert.strictEqual(fakeDb.lastSql(), "SELECT * FROM `post` WHERE `id` IN (?) AND `deleted_at` IS NULL LIMIT 1")
    assert.deepStrictEqual(fakeDb.lastParams(), [[9, 10]])
  })

  it("findOneBy({}) throws a clear error", async () => {
    await assert.rejects(() => repo.findOneBy({}), /findOneBy requires at least one constraint/)
    assert.strictEqual(fakeDb.calls.length, 0)
  })

  it("count with operators", async () => {
    fakeDb.nextRows = [{ count: 4 }]
    assert.strictEqual(await repo.count({ score: { $gt: 5 }, $or: [{ a: 1 }, { b: 2 }] }), 4)
    assert.strictEqual(fakeDb.lastSql(), "SELECT COUNT(*) AS `count` FROM `post` WHERE `score` > ? AND (`a` = ? OR `b` = ?)")
  })

  it("count({ col: null }) counts nothing matching (1 = 0), like findBy", async () => {
    fakeDb.nextRows = [{ count: 0 }]
    await repo.count({ col: null })
    assert.strictEqual(fakeDb.lastSql(), "SELECT COUNT(*) AS `count` FROM `post` WHERE 1 = 0")
  })

  it("findBy with operators and pagination", async () => {
    await repo.findBy({ id: { $in: [1, 2] } }, { perPage: 10, order_by: "id", order: "desc" })
    assert.strictEqual(fakeDb.lastSql(), "SELECT * FROM `post` WHERE `id` IN (?) ORDER BY `id` DESC LIMIT 10 OFFSET 0")
  })
})
