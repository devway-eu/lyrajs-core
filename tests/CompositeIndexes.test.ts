import "reflect-metadata"

import { before, describe, it } from "node:test"
import * as assert from "node:assert"

/**
 * I6: composite unique (and plain) indexes declared on @Table, built into the schema, diffed by definition (F12),
 * generated as SQL; isUniqueViolation() and ConflictException for duplicates.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let Table: Any
let Column: Any
let EntitySchemaBuilder: Any
let SchemaDiffer: Any
let DatabaseSchema: Any
let MigrationGenerator: Any
let isUniqueViolation: Any
let errors: Any

before(async () => {
  ;({ Table, Column } = await import("../src/orm/decorator/index.ts"))
  ;({ EntitySchemaBuilder } = await import("../src/orm/migration/builder/EntitySchemaBuilder.ts"))
  ;({ SchemaDiffer } = await import("../src/orm/migration/differ/SchemaDiffer.ts"))
  ;({ DatabaseSchema } = await import("../src/orm/migration/interfaces/DatabaseSchema.ts"))
  ;({ MigrationGenerator } = await import("../src/orm/migration/generator/MigrationGenerator.ts"))
  ;({ isUniqueViolation } = await import("../src/orm/uniqueViolation.ts"))
  errors = await import("../src/errors/index.ts")
})

const entity = (name: string, options: Any, columns: string[] = ["requester", "addressee", "created_at"]) => {
  const Cls = { [name]: class {} }[name]
  Column({ type: "bigint", pk: true })(Cls.prototype, "id")
  for (const column of columns) Column({ type: "bigint" })(Cls.prototype, column)
  Table(options)(Cls)
  return Cls
}
const build = (Cls: Any) => (new EntitySchemaBuilder() as Any).buildTableDefinition(Cls)
const idx = (name: string, columns: string[], unique: boolean) => ({ name, columns, unique, type: "BTREE" })

describe("@Table({ unique, indexes })", () => {
  it("@Table() without options works as before", () => {
    const Cls = entity("Plain", undefined)
    assert.strictEqual(Reflect.getMetadata("entity:table", Cls), "plain")
    assert.deepStrictEqual(build(Cls).indexes, [])
  })

  it("a composite unique index from a column list: idx_<table>_<col1>_<col2>", () => {
    const table = build(entity("Contact", { unique: [["requester", "addressee"]] }))
    assert.deepStrictEqual(table.indexes, [idx("idx_contact_requester_addressee", ["requester", "addressee"], true)])
  })

  it("a named unique index, and plain composite indexes", () => {
    const table = build(
      entity("Follow", {
        unique: [{ name: "uniq_follow", columns: ["requester", "addressee"] }],
        indexes: [["created_at", "requester"]]
      })
    )
    assert.deepStrictEqual(table.indexes, [
      idx("uniq_follow", ["requester", "addressee"], true),
      idx("idx_follow_created_at_requester", ["created_at", "requester"], false)
    ])
  })

  it("a name over MySQL's 64 characters is shortened with a stable hash", () => {
    const long = ["a_very_long_column_name_one", "a_very_long_column_name_two", "a_very_long_column_name_three"]
    const first = build(entity("Membershipgrant", { unique: [long] }, long)).indexes[0].name
    const second = build(entity("Membershipgrant", { unique: [long] }, long)).indexes[0].name
    assert.ok(first.length <= 64, first)
    assert.strictEqual(first, second)
    assert.match(first, /^idx_membershipgrant_a_very_long.*_[0-9a-f]{8}$/)
  })

  for (const [label, options, message] of [
    ["an unknown column", { unique: [["requester", "nobody"]] }, /Blocklist.*"nobody".*not a column/],
    ["an empty column list", { unique: [[]] }, /Blocklist.*at least one column/],
    ["the same columns twice", { unique: [["requester", "addressee"], ["requester", "addressee"]] }, /Blocklist.*declared twice/],
    ["the same name twice", { unique: [{ name: "u", columns: ["requester"] }], indexes: [{ name: "u", columns: ["addressee"] }] }, /Blocklist.*"u".*twice/],
    ["a column listed twice", { unique: [["requester", "requester"]] }, /Blocklist.*"requester" twice/]
  ] as const) {
    it(`refuses ${label}, naming the entity`, () => {
      assert.throws(() => build(entity("Blocklist", options)), message)
    })
  }
})

describe("migrations", () => {
  const schemaOf = (...tables: Any[]) => {
    const schema = new DatabaseSchema()
    tables.forEach((t) => schema.addTable(t))
    return schema
  }
  const statements = (body: string) =>
    body
      .split("\n")
      .map((l) => l.match(/connection\.query\(`(.*)`\)/)?.[1])
      .filter(Boolean)
      .map((s: Any) => s.replace(/\\`/g, "`"))

  const withIndexes = (indexes: Any[]) => ({
    name: "contact",
    columns: [
      { name: "id", type: "bigint", primary: true, nullable: false },
      { name: "requester", type: "bigint", nullable: false },
      { name: "addressee", type: "bigint", nullable: false }
    ],
    indexes,
    foreignKeys: []
  })
  const composite = idx("idx_contact_requester_addressee", ["requester", "addressee"], true)

  it("adding a composite unique index to an existing table: ADD UNIQUE INDEX on both columns", () => {
    const diff = new SchemaDiffer().diff(schemaOf(withIndexes([])), schemaOf(withIndexes([composite])))
    const up = statements(new MigrationGenerator(null).generateUpSQL(diff))
    assert.deepStrictEqual(up, ["ALTER TABLE `contact` ADD UNIQUE INDEX `idx_contact_requester_addressee` (`requester`, `addressee`)"])
  })

  it("the summary gives the query listing the rows that would block it", () => {
    const diff = new SchemaDiffer().diff(schemaOf(withIndexes([])), schemaOf(withIndexes([composite])))
    const lines: string[] = []
    const original = console.log
    console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "))
    try {
      new MigrationGenerator(null).printDiffSummary(diff)
    } finally {
      console.log = original
    }
    // eslint-disable-next-line no-control-regex
    const summary = lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
    assert.ok(
      summary.includes(
        "SELECT `requester`, `addressee`, COUNT(*) AS `rows` FROM `contact` WHERE `requester` IS NOT NULL AND `addressee` IS NOT NULL GROUP BY `requester`, `addressee` HAVING COUNT(*) > 1"
      ),
      summary
    )
  })

  it("no duplicate query for a new table", () => {
    const diff = new SchemaDiffer().diff(schemaOf(), schemaOf(withIndexes([composite])))
    const lines: string[] = []
    const original = console.log
    console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "))
    try {
      new MigrationGenerator(null).printDiffSummary(diff)
    } finally {
      console.log = original
    }
    assert.ok(!lines.join("\n").includes("HAVING COUNT(*) > 1"))
  })

  it("an index already there with the same columns in another order is a different index", () => {
    const reversed = idx("idx_contact_addressee_requester", ["addressee", "requester"], true)
    const diff = new SchemaDiffer().diff(schemaOf(withIndexes([reversed])), schemaOf(withIndexes([composite])))
    assert.deepStrictEqual(diff.indexesToAdd.map((a: Any) => a.index.name), ["idx_contact_requester_addressee"])
    // uniqueness on (addressee, requester) is the same set of pairs: not lost
    assert.strictEqual(diff.isDestructive(), false)
  })

  it("dropping an undeclared composite unique index is destructive", () => {
    const diff = new SchemaDiffer().diff(schemaOf(withIndexes([composite])), schemaOf(withIndexes([])))
    assert.strictEqual(diff.isDestructive(), true)
  })
})

describe("isUniqueViolation / ConflictException", () => {
  const dup = (message: string) => Object.assign(new Error(message), { code: "ER_DUP_ENTRY", errno: 1062 })

  it("recognizes a duplicate-key error (MySQL 8 and MariaDB / 5.7 messages)", () => {
    const mysql8 = dup("Duplicate entry '1-2' for key 'contact.idx_contact_requester_addressee'")
    const mariadb = dup("Duplicate entry '1-2' for key 'idx_contact_requester_addressee'")
    for (const error of [mysql8, mariadb]) {
      assert.strictEqual(isUniqueViolation(error), true)
      assert.strictEqual(isUniqueViolation(error, "idx_contact_requester_addressee"), true)
      assert.strictEqual(isUniqueViolation(error, "idx_user_email"), false)
    }
  })

  it("is false for other errors and values", () => {
    assert.strictEqual(isUniqueViolation(new Error("Duplicate entry")), false)
    assert.strictEqual(isUniqueViolation(Object.assign(new Error("x"), { code: "ER_NO_REFERENCED_ROW_2" })), false)
    assert.strictEqual(isUniqueViolation(null), false)
    assert.strictEqual(isUniqueViolation("ER_DUP_ENTRY"), false)
  })

  it("ConflictException is a 409 HttpException", () => {
    const error = new errors.ConflictException("Already following")
    assert.ok(error instanceof errors.HttpException)
    assert.strictEqual(error.status, 409)
    assert.strictEqual(error.message, "Already following")
    assert.strictEqual(new errors.ConflictException().message, "Conflict")
  })
})
