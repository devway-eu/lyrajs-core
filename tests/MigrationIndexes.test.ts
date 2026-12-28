import "reflect-metadata"

import { describe, it } from "node:test"
import assert from "node:assert"

import { EntitySchemaBuilder } from "../src/orm/migration/builder/EntitySchemaBuilder.ts"
import { Column, Table } from "../src/orm/decorator/index.ts"
import { SchemaDiffer } from "../src/orm/migration/differ/SchemaDiffer.ts"
import { MigrationGenerator } from "../src/orm/migration/generator/MigrationGenerator.ts"
import { DatabaseSchema } from "../src/orm/migration/interfaces/DatabaseSchema.ts"
import type { IndexDefinition, SchemaDiff, TableDefinition } from "../src/orm/migration/interfaces/types.ts"

/**
 * F12: unique indexes in migrations.
 * One naming rule (idx_<table>_<column>), indexes compared by definition (columns + uniqueness), duplicates
 * removed without losing uniqueness, undeclared unique indexes dropped as destructive with a warning.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const idx = (name: string, columns: string[], unique: boolean): IndexDefinition => ({ name, columns, unique, type: "BTREE" })

const userColumns = () => [
  { name: "id", type: "bigint", primary: true, nullable: false, autoIncrement: true },
  { name: "email", type: "varchar", length: 255, nullable: false, unique: true },
  { name: "nickname", type: "varchar", length: 255, nullable: true },
  { name: "profile", type: "bigint", nullable: true, unique: true } // one-to-one: unique + foreign key
]

const profileFk = () => ({
  name: "fk_user_profile",
  column: "profile",
  referencedTable: "profile",
  referencedColumn: "id",
  onUpdate: "CASCADE",
  onDelete: "RESTRICT"
})

/** What the entities ask for (as EntitySchemaBuilder builds it) */
const desiredUser = (): TableDefinition => ({
  name: "user",
  columns: userColumns() as Any,
  indexes: [idx("idx_user_email", ["email"], true), idx("idx_user_profile", ["profile"], true), idx("fk_user_profile", ["profile"], false)],
  foreignKeys: [profileFk()] as Any
})

const profileTable = (): TableDefinition => ({
  name: "profile",
  columns: [{ name: "id", type: "bigint", primary: true, nullable: false, autoIncrement: true }] as Any,
  indexes: [],
  foreignKeys: []
})

const schemaOf = (...tables: TableDefinition[]) => {
  const schema = new DatabaseSchema()
  tables.forEach((t) => schema.addTable(t))
  return schema
}

/** The database as Thinknaps has it: every unique column indexed twice (inline name + idx_*) */
const currentWithDuplicates = (): TableDefinition => ({
  ...desiredUser(),
  indexes: [
    idx("email", ["email"], true),
    idx("fk_user_profile", ["profile"], false),
    idx("idx_user_email", ["email"], true),
    idx("idx_user_profile", ["profile"], true),
    idx("profile", ["profile"], true)
  ]
})

const generator = () => new MigrationGenerator(null) as Any
const migrationOf = (diff: SchemaDiff) => generator().buildMigrationClass("Migration_1", 1, diff) as string
const upOf = (diff: SchemaDiff) => generator().generateUpSQL(diff) as string
const downOf = (diff: SchemaDiff) => generator().generateDownSQL(diff) as string
const dryRunOf = (diff: SchemaDiff) => generator().generateDryRunSQL(diff) as string

const summaryOf = (diff: SchemaDiff) => {
  const lines: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "))
  try {
    generator().printDiffSummary(diff)
  } finally {
    console.log = original
  }
  // eslint-disable-next-line no-control-regex
  return lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
}

/** Statements of a generated up()/down() body, as SQL (unescaped) */
const statements = (body: string) =>
  body
    .split("\n")
    .map((l) => l.match(/connection\.query\(`(.*)`\)/)?.[1])
    .filter((s): s is string => !!s)
    .map((s) => s.replace(/\\`/g, "`"))

const differ = new SchemaDiffer()

describe("F12: one naming rule for unique indexes", () => {
  it("the entity builder gives a unique column one index, idx_<table>_<column>", () => {
    class Account {}
    Column({ type: "bigint", pk: true })(Account.prototype, "id")
    Column({ type: "varchar", size: 255, unique: true })(Account.prototype, "email")
    Table()(Account)

    const table = (new EntitySchemaBuilder() as Any).buildTableDefinition(Account) as TableDefinition
    const uniques = table.indexes.filter((i) => i.unique)
    assert.deepStrictEqual(uniques, [idx("idx_account_email", ["email"], true)])
  })

  it("a new table gets exactly one unique index per unique column (no inline UNIQUE)", () => {
    const diff = differ.diff(schemaOf(), schemaOf(profileTable(), desiredUser()))
    const sql = statements(upOf(diff))

    const create = sql.find((s) => s.startsWith("CREATE TABLE IF NOT EXISTS `user`"))!
    assert.ok(create, sql.join("\n"))
    assert.ok(!/\bUNIQUE\b/.test(create), create)

    const uniqueAdds = sql.filter((s) => s.includes("ADD UNIQUE INDEX") && s.startsWith("ALTER TABLE `user`"))
    assert.deepStrictEqual(uniqueAdds, [
      "ALTER TABLE `user` ADD UNIQUE INDEX `idx_user_email` (`email`)",
      "ALTER TABLE `user` ADD UNIQUE INDEX `idx_user_profile` (`profile`)"
    ])
  })
})

describe("F12: indexes compared by definition", () => {
  it("a legacy index named after its column counts as the declared one: no SQL", () => {
    const current = {
      ...desiredUser(),
      indexes: [idx("email", ["email"], true), idx("profile", ["profile"], true), idx("fk_user_profile", ["profile"], false)]
    }
    const diff = differ.diff(schemaOf(profileTable(), current), schemaOf(profileTable(), desiredUser()))
    assert.deepStrictEqual(diff.indexesToAdd, [])
    assert.deepStrictEqual(diff.indexesToRemove, [])
    assert.strictEqual(diff.isEmpty(), true)
  })

  it("an index matching by name and definition: no SQL", () => {
    const diff = differ.diff(schemaOf(profileTable(), desiredUser()), schemaOf(profileTable(), desiredUser()))
    assert.strictEqual(diff.isEmpty(), true)
  })

  it("an index with the declared name but another definition is replaced in one statement", () => {
    const current = {
      ...desiredUser(),
      indexes: [idx("idx_user_email", ["email", "nickname"], true), idx("idx_user_profile", ["profile"], true), idx("fk_user_profile", ["profile"], false)]
    }
    const diff = differ.diff(schemaOf(profileTable(), current), schemaOf(profileTable(), desiredUser()))
    const up = statements(upOf(diff))
    assert.deepStrictEqual(up, ["ALTER TABLE `user` DROP INDEX `idx_user_email`, ADD UNIQUE INDEX `idx_user_email` (`email`)"])

    const down = statements(downOf(diff))
    assert.deepStrictEqual(down, ["ALTER TABLE `user` DROP INDEX `idx_user_email`, ADD UNIQUE INDEX `idx_user_email` (`email`, `nickname`)"])
  })

  it("column names are compared case-insensitively (MySQL identifiers)", () => {
    const current = {
      ...desiredUser(),
      indexes: [idx("EMAIL", ["Email"], true), idx("idx_user_profile", ["profile"], true), idx("fk_user_profile", ["profile"], false)]
    }
    const diff = differ.diff(schemaOf(profileTable(), current), schemaOf(profileTable(), desiredUser()))
    assert.strictEqual(diff.isEmpty(), true)
  })
})

describe("F12: duplicate unique indexes (inline name + idx_*)", () => {
  const diff = () => differ.diff(schemaOf(profileTable(), currentWithDuplicates()), schemaOf(profileTable(), desiredUser()))

  it("drops the inline duplicate and keeps idx_<table>_<column>", () => {
    const d = diff()
    assert.deepStrictEqual(d.indexesToAdd, [])
    assert.deepStrictEqual(
      d.indexesToRemove.map((r: Any) => [r.table, r.index, r.reason]),
      [
        ["user", "email", "duplicate"],
        ["user", "profile", "duplicate"]
      ]
    )
  })

  it("never drops both indexes of a pair, whatever the order the database lists them in", () => {
    for (const order of [currentWithDuplicates().indexes, [...currentWithDuplicates().indexes].reverse()]) {
      const d = differ.diff(schemaOf(profileTable(), { ...currentWithDuplicates(), indexes: order }), schemaOf(profileTable(), desiredUser()))
      const removed = new Set(d.indexesToRemove.map((r: Any) => r.index))
      assert.ok(!removed.has("idx_user_email") && !removed.has("idx_user_profile"), [...removed].join(", "))
      assert.ok(removed.has("email") && removed.has("profile"))
      for (const sql of statements(upOf(d))) assert.ok(!sql.includes("idx_user_"), sql)
    }
  })

  it("keeps one of three identical indexes when none has the declared name", () => {
    const current = {
      ...desiredUser(),
      indexes: [idx("email", ["email"], true), idx("email_2", ["email"], true), idx("idx_user_profile", ["profile"], true), idx("fk_user_profile", ["profile"], false)]
    }
    const d = differ.diff(schemaOf(profileTable(), current), schemaOf(profileTable(), desiredUser()))
    assert.deepStrictEqual(d.indexesToRemove.map((r: Any) => r.index), ["email_2"])
    assert.deepStrictEqual(d.indexesToAdd, [])
  })

  it("is not destructive (no uniqueness lost)", () => {
    assert.strictEqual(diff().isDestructive(), false)
    assert.match(migrationOf(diff()), /readonly isDestructive = false/)
  })

  it("up() drops each duplicate in its own statement, down() puts them back", () => {
    const up = statements(upOf(diff()))
    assert.deepStrictEqual(up, ["ALTER TABLE `user` DROP INDEX `email`", "ALTER TABLE `user` DROP INDEX `profile`"])
    const down = statements(downOf(diff()))
    assert.deepStrictEqual(down, [
      "ALTER TABLE `user` ADD UNIQUE INDEX `email` (`email`)",
      "ALTER TABLE `user` ADD UNIQUE INDEX `profile` (`profile`)"
    ])
  })

  it("the dry run lists the same statements as up()", () => {
    const dry = dryRunOf(diff())
    assert.match(dry, /ALTER TABLE \\`user\\` DROP INDEX \\`email\\`/)
    assert.match(dry, /ALTER TABLE \\`user\\` DROP INDEX \\`profile\\`/)
  })

  it("the summary says how many duplicates are removed", () => {
    assert.match(summaryOf(diff()), /2 duplicate unique indexes removed/)
    assert.doesNotMatch(summaryOf(diff()), /uniqueness/i)
  })
})

describe("F12: indexes the entities don't declare", () => {
  const withUndeclared = () => ({
    ...desiredUser(),
    indexes: [...desiredUser().indexes, idx("nickname", ["nickname"], true), idx("idx_user_nickname_search", ["nickname"], false)]
  })
  const diff = () => differ.diff(schemaOf(profileTable(), withUndeclared()), schemaOf(profileTable(), desiredUser()))

  it("an undeclared unique index is dropped and marks the migration destructive", () => {
    const d = diff()
    const nickname = d.indexesToRemove.find((r: Any) => r.index === "nickname") as Any
    assert.strictEqual(nickname.reason, "not_declared")
    assert.strictEqual(nickname.losesUniqueness, true)
    assert.strictEqual(d.isDestructive(), true)
    assert.match(migrationOf(d), /readonly isDestructive = true/)
  })

  it("an undeclared non-unique index is dropped without being destructive", () => {
    const current = { ...desiredUser(), indexes: [...desiredUser().indexes, idx("idx_user_nickname_search", ["nickname"], false)] }
    const d = differ.diff(schemaOf(profileTable(), current), schemaOf(profileTable(), desiredUser()))
    assert.deepStrictEqual(d.indexesToRemove.map((r: Any) => [r.index, r.losesUniqueness]), [["idx_user_nickname_search", false]])
    assert.strictEqual(d.isDestructive(), false)
  })

  it("the warning names each unique index dropped and its table", () => {
    const summary = summaryOf(diff())
    assert.match(summary, /Unique indexes dropped \(uniqueness lost\): 1/)
    assert.match(summary, /- user\.nickname \(nickname\)/)
  })

  it("down() restores the dropped indexes with their definitions", () => {
    const down = statements(downOf(diff()))
    assert.ok(down.includes("ALTER TABLE `user` ADD UNIQUE INDEX `nickname` (`nickname`)"), down.join("\n"))
    assert.ok(down.includes("ALTER TABLE `user` ADD INDEX `idx_user_nickname_search` (`nickname`)"), down.join("\n"))
  })

  it("making a declared unique column non-unique drops its index as destructive", () => {
    const desired = {
      ...desiredUser(),
      columns: userColumns().map((c) => (c.name === "email" ? { ...c, unique: false } : c)) as Any,
      indexes: desiredUser().indexes.filter((i) => i.name !== "idx_user_email")
    }
    const d = differ.diff(schemaOf(profileTable(), desiredUser()), schemaOf(profileTable(), desired))
    assert.deepStrictEqual(d.indexesToRemove.map((r: Any) => [r.index, r.reason]), [["idx_user_email", "not_declared"]])
    assert.strictEqual(d.isDestructive(), true)
  })
})

describe("F12: ADD INDEX on an existing table", () => {
  it("a column made unique gets ADD UNIQUE INDEX", () => {
    const desired = {
      ...desiredUser(),
      columns: userColumns().map((c) => (c.name === "nickname" ? { ...c, unique: true } : c)) as Any,
      indexes: [...desiredUser().indexes, idx("idx_user_nickname", ["nickname"], true)]
    }
    const d = differ.diff(schemaOf(profileTable(), desiredUser()), schemaOf(profileTable(), desired))
    assert.deepStrictEqual(statements(upOf(d)), ["ALTER TABLE `user` ADD UNIQUE INDEX `idx_user_nickname` (`nickname`)"])
    assert.deepStrictEqual(statements(downOf(d)), ["ALTER TABLE `user` DROP INDEX `idx_user_nickname`"])
    assert.strictEqual(d.isDestructive(), false)
  })

  it("an added unique column gets ADD COLUMN then ADD UNIQUE INDEX", () => {
    const desired = {
      ...desiredUser(),
      columns: [...userColumns(), { name: "invite_code", type: "varchar", length: 32, nullable: true, unique: true }] as Any,
      indexes: [...desiredUser().indexes, idx("idx_user_invite_code", ["invite_code"], true)]
    }
    const d = differ.diff(schemaOf(profileTable(), desiredUser()), schemaOf(profileTable(), desired))
    const up = statements(upOf(d))
    assert.deepStrictEqual(up, [
      "ALTER TABLE `user` ADD COLUMN `invite_code` VARCHAR(32) NULL", // explicit NULL (F27)
      "ALTER TABLE `user` ADD UNIQUE INDEX `idx_user_invite_code` (`invite_code`)"
    ])
  })
})
