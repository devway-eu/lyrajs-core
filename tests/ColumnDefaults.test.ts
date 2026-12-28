import { before, describe, it } from "node:test"
import * as assert from "node:assert"

/**
 * F16: column defaults written from the column type (CREATE TABLE and ADD COLUMN), checked at generation, and
 * compared with the database's (MySQL / MariaDB forms) without phantom changes.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let formatColumnDefault: Any
let supportsExpressionDefaults: Any
let MigrationGenerator: Any
let SchemaDiffer: Any
let DatabaseSchema: Any

before(async () => {
  ;({ formatColumnDefault, supportsExpressionDefaults } = await import("../src/orm/migration/generator/columnDefault.ts"))
  ;({ MigrationGenerator } = await import("../src/orm/migration/generator/MigrationGenerator.ts"))
  ;({ SchemaDiffer } = await import("../src/orm/migration/differ/SchemaDiffer.ts"))
  ;({ DatabaseSchema } = await import("../src/orm/migration/interfaces/DatabaseSchema.ts"))
})

const col = (type: string, extra: Any = {}) => ({ name: "c", type, nullable: true, ...extra })
const fmt = (type: string, value: unknown, extra: Any = {}, version?: string) =>
  formatColumnDefault(col(type, { default: value, ...extra }), { table: "t", serverVersion: version })

describe("formatColumnDefault: SQL from the column type", () => {
  it("no default: null", () => {
    assert.strictEqual(fmt("varchar", undefined), null)
  })

  for (const [value, sql] of [
    [true, "1"],
    [false, "0"],
    ["true", "1"],
    ["false", "0"],
    [1, "1"],
    [0, "0"],
    ["1", "1"]
  ] as const) {
    it(`bool ${JSON.stringify(value)} → ${sql} (was '${value}', refused by MySQL)`, () => {
      assert.strictEqual(fmt("bool", value), sql)
    })
  }

  it("numbers unquoted", () => {
    assert.strictEqual(fmt("int", 5), "5")
    assert.strictEqual(fmt("bigint", "42"), "42")
    assert.strictEqual(fmt("decimal", 1.25), "1.25")
    assert.strictEqual(fmt("float", "-0.5"), "-0.5")
  })

  it("strings quoted, quotes and backslashes escaped", () => {
    assert.strictEqual(fmt("varchar", "draft"), "'draft'")
    assert.strictEqual(fmt("varchar", "it's"), "'it''s'")
    assert.strictEqual(fmt("varchar", "a\\b"), "'a\\\\b'")
  })

  it("enum: quoted, and must be one of enumValues", () => {
    assert.strictEqual(fmt("enum", "ACTIVE", { enumValues: ["ACTIVE", "INACTIVE"] }), "'ACTIVE'")
    assert.throws(() => fmt("enum", "GONE", { enumValues: ["ACTIVE"] }), /t\.c.*"GONE".*ACTIVE/)
  })

  it("timestamp / datetime: CURRENT_TIMESTAMP unquoted, other values quoted", () => {
    assert.strictEqual(fmt("timestamp", "CURRENT_TIMESTAMP"), "CURRENT_TIMESTAMP")
    assert.strictEqual(fmt("datetime", "current_timestamp(3)"), "CURRENT_TIMESTAMP(3)")
    assert.strictEqual(fmt("datetime", "2026-01-01 00:00:00"), "'2026-01-01 00:00:00'")
    assert.strictEqual(fmt("date", new Date("2026-01-02T00:00:00Z")), "'2026-01-02'")
  })

  it("text / blob / json: expression form, JSON encoded", () => {
    assert.strictEqual(fmt("text", "hello"), "('hello')")
    assert.strictEqual(fmt("json", { a: 1 }), `('{"a":1}')`)
    assert.strictEqual(fmt("json", ["x"]), `('["x"]')`)
  })

  it("null: DEFAULT NULL on a nullable column, refused on NOT NULL", () => {
    assert.strictEqual(fmt("varchar", null), "NULL")
    assert.throws(() => fmt("varchar", null, { nullable: false }), /t\.c.*NOT NULL/)
  })

  it("an invalid default throws, naming the table and column", () => {
    assert.throws(() => fmt("int", "abc"), /t\.c.*"abc".*int/)
    assert.throws(() => fmt("bool", "yes"), /t\.c.*"yes".*bool/)
  })
})

describe("expression defaults and server versions", () => {
  it("supported from MySQL 8.0.13 and MariaDB 10.2", () => {
    assert.strictEqual(supportsExpressionDefaults("8.0.30"), true)
    assert.strictEqual(supportsExpressionDefaults("8.0.13"), true)
    assert.strictEqual(supportsExpressionDefaults("8.0.12"), false)
    assert.strictEqual(supportsExpressionDefaults("5.7.44"), false)
    assert.strictEqual(supportsExpressionDefaults("5.7.44-log"), false)
    assert.strictEqual(supportsExpressionDefaults("10.5.21-MariaDB-1:10.5.21+maria~ubu2004"), true)
    assert.strictEqual(supportsExpressionDefaults("11.4.2-MariaDB"), true)
    assert.strictEqual(supportsExpressionDefaults("10.1.48-MariaDB"), false)
    assert.strictEqual(supportsExpressionDefaults(undefined), true) // unknown: not refused
  })

  it("a text / json default on an older server is refused with the minimum version, entity and column", () => {
    assert.throws(() => fmt("json", { a: 1 }, {}, "5.7.44"), /t\.c.*MySQL 8\.0\.13.*MariaDB 10\.2.*5\.7\.44/)
    assert.strictEqual(fmt("varchar", "x", {}, "5.7.44"), "'x'") // other types are fine
  })
})

describe("generated SQL (CREATE TABLE / ADD COLUMN)", () => {
  const table = {
    name: "note",
    columns: [
      { name: "id", type: "bigint", primary: true, nullable: false, autoIncrement: true },
      { name: "is_pinned", type: "bool", nullable: false, default: true },
      { name: "position", type: "int", nullable: false, default: 0 },
      { name: "title", type: "varchar", length: 255, nullable: false, default: "it's `x` ${y} a\\b" },
      { name: "settings", type: "json", nullable: true, default: { a: 1 } },
      { name: "created_at", type: "timestamp", nullable: false, default: "CURRENT_TIMESTAMP" }
    ],
    indexes: [],
    foreignKeys: []
  }

  /** Evaluates a generated `connection.query(\`...\`)` template literal: the SQL the migration will send */
  const runtimeSql = (generated: string) => new Function(`return \`${generated}\``)() as string

  it("CREATE TABLE writes each default from its type, and the migration code yields valid SQL", () => {
    const generator = new MigrationGenerator(null)
    const sql = runtimeSql(generator.generateCreateTableSQL(table))
    assert.match(sql, /`is_pinned` BOOL NOT NULL DEFAULT 1/)
    assert.match(sql, /`position` INT NOT NULL DEFAULT 0/)
    assert.ok(sql.includes("`title` VARCHAR(255) NOT NULL DEFAULT 'it''s `x` ${y} a\\\\b'"), sql)
    assert.ok(sql.includes(`\`settings\` JSON NULL DEFAULT ('{"a":1}')`), sql) // explicit NULL (F27)
    assert.match(sql, /`created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP/)
  })

  it("ADD COLUMN uses the same rules", () => {
    const generator = new MigrationGenerator(null)
    const sql = runtimeSql(generator.generateAddColumnSQL("note", table.columns[1]))
    assert.strictEqual(sql, "ALTER TABLE `note` ADD COLUMN `is_pinned` BOOL NOT NULL DEFAULT 1")
  })

  it("on MySQL 5.7, a JSON default is refused at generation", () => {
    const generator = new MigrationGenerator(null)
    generator.serverVersion = "5.7.44"
    assert.throws(() => generator.generateCreateTableSQL(table), /note\.settings.*MySQL 8\.0\.13/)
  })
})

describe("differ: unchanged defaults are not reported (MySQL and MariaDB forms)", () => {
  const diffDefault = (dbType: string, dbDefault: unknown, entityType: string, entityDefault: unknown, extra: Any = {}) => {
    const current = new DatabaseSchema()
    current.addTable({ name: "t", columns: [{ name: "c", type: dbType, nullable: true, default: dbDefault, ...extra }], indexes: [], foreignKeys: [] })
    const desired = new DatabaseSchema()
    desired.addTable({ name: "t", columns: [{ name: "c", type: entityType, nullable: true, default: entityDefault, ...extra }], indexes: [], foreignKeys: [] })
    return new SchemaDiffer().diff(current, desired).columnsToModify.filter((c: Any) => c.changeType === "DEFAULT_CHANGE")
  }

  for (const [label, dbType, dbDefault, entityType, entityDefault] of [
    ["bool true (MySQL '1')", "tinyint", "1", "bool", true],
    ["bool false", "tinyint", "0", "bool", false],
    ["int", "int", "5", "int", 5],
    ["string (MySQL)", "varchar", "draft", "varchar", "draft"],
    ["string (MariaDB, quoted)", "varchar", "'draft'", "varchar", "draft"],
    ["string with a quote (MariaDB)", "varchar", "'it''s'", "varchar", "it's"],
    ["no default (MariaDB 'NULL')", "varchar", "NULL", "varchar", undefined],
    ["no default (MySQL null)", "varchar", null, "varchar", undefined],
    ["CURRENT_TIMESTAMP (MariaDB current_timestamp())", "timestamp", "current_timestamp()", "timestamp", "CURRENT_TIMESTAMP"],
    ["json (MySQL 8 expression)", "json", "_utf8mb4\\'{\"a\": 1}\\'", "json", { a: 1 }],
    ["json (MariaDB)", "longtext", "'{\"a\":1}'", "json", { a: 1 }]
  ] as const) {
    it(label, () => {
      assert.deepStrictEqual(diffDefault(dbType, dbDefault, entityType, entityDefault), [])
    })
  }

  it("a real change is still reported", () => {
    assert.strictEqual(diffDefault("varchar", "'draft'", "varchar", "published").length, 1)
    assert.strictEqual(diffDefault("tinyint", "1", "bool", false).length, 1)
  })
})
