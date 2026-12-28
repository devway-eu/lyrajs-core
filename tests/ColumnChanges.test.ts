import "reflect-metadata"

import { before, describe, it } from "node:test"
import * as assert from "node:assert"

/**
 * F27: column changes in migrations.
 * - the comparison: a database made by 2.5.1's generator gives an empty diff (MySQL 8, 5.7, MariaDB shapes)
 * - MODIFY COLUMN with the full definition (charset, collation, comment, ON UPDATE, unsigned restated)
 * - foreign keys dropped / re-added around a changed column; a referenced column changing alone is refused
 * - narrowing changes: destructive, with the query that finds the rows in the way
 * - confirmed renames: CHANGE COLUMN, indexes and foreign keys follow, nothing left afterwards
 * - down() restores the previous definitions
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
let SchemaIntrospector: Any
let SchemaDiffer: Any
let DatabaseSchema: Any
let MigrationGenerator: Any
let EntitySchemaBuilder: Any
let Column: Any
let Table: Any

before(async () => {
  ;({ SchemaIntrospector } = await import("../src/orm/migration/introspector/SchemaIntrospector.ts"))
  ;({ SchemaDiffer } = await import("../src/orm/migration/differ/SchemaDiffer.ts"))
  ;({ DatabaseSchema } = await import("../src/orm/migration/interfaces/DatabaseSchema.ts"))
  ;({ MigrationGenerator } = await import("../src/orm/migration/generator/MigrationGenerator.ts"))
  ;({ EntitySchemaBuilder } = await import("../src/orm/migration/builder/EntitySchemaBuilder.ts"))
  ;({ Column, Table } = await import("../src/orm/decorator/index.ts"))
})

// ---- helpers ---------------------------------------------------------------------------------------------------

/** information_schema.COLUMNS row, as the introspector selects it */
const colRow = (name: string, dataType: string, columnType: string, extra: Any = {}) => ({
  name,
  type: dataType,
  columnType,
  length: null,
  precision: null,
  scale: null,
  nullable: "YES",
  defaultValue: null,
  columnKey: "",
  extra: "",
  comment: "",
  charset: null,
  collation: null,
  ...extra
})

/** A connection answering the introspector's information_schema queries for one table */
const fakeConnection = (table: string, columns: Any[], checks: Any[] | "unsupported" = "unsupported") => ({
  query: async (sql: string) => {
    if (sql.includes("information_schema.TABLES") && sql.includes("COUNT(*)")) return [[{ count: 2 }], []]
    if (sql.includes("information_schema.TABLES")) return [[{ TABLE_NAME: table }], []]
    if (sql.includes("information_schema.COLUMNS")) return [columns, []]
    if (sql.includes("CHECK_CONSTRAINTS")) {
      if (checks === "unsupported") throw Object.assign(new Error("Unknown table 'CHECK_CONSTRAINTS'"), { code: "ER_UNKNOWN_TABLE" })
      return [checks, []]
    }
    return [[], []]
  }
})

const entityTable = (name: string, define: (cls: Any) => void) => {
  const Cls = { [name]: class {} }[name]
  define(Cls)
  Table()(Cls)
  return (new EntitySchemaBuilder() as Any).buildTableDefinition(Cls)
}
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
    .map((s: Any) => new Function(`return \`${s}\``)() as string)
const up = (diff: Any) => statements(new MigrationGenerator(null).generateUpSQL(diff))
const down = (diff: Any) => statements(new MigrationGenerator(null).generateDownSQL(diff))
const summaryOf = (diff: Any) => {
  const lines: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "))
  try {
    new MigrationGenerator(null).printDiffSummary(diff)
  } finally {
    console.log = original
  }
  // eslint-disable-next-line no-control-regex
  return lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "")
}

// The entity every "2.5.1 database" below was generated from
const accountEntity = () =>
  entityTable("Account", (A) => {
    Column({ type: "bigint", pk: true })(A.prototype, "id")
    Column({ type: "varchar", size: 255 })(A.prototype, "username")
    Column({ type: "text", nullable: true })(A.prototype, "bio")
    Column({ type: "bool", default: false })(A.prototype, "is_active")
    Column({ type: "int", default: 0 })(A.prototype, "score")
    Column({ type: "timestamp" })(A.prototype, "created_at")
    Column({ type: "json", nullable: true })(A.prototype, "settings")
    Column({ type: "enum", enumValues: ["ROLE_USER", "ROLE_ADMIN"], default: "ROLE_USER" })(A.prototype, "role")
    Column({ type: "decimal", size: "10,2" })(A.prototype, "price")
    Column({ type: "mediumtext", nullable: true })(A.prototype, "notes")
  })

// ---- the baseline: a database made by 2.5.1 gives an empty diff -------------------------------------------------

describe("a database created by 2.5.1's generator gives an empty diff", () => {
  const mysql8 = [
    colRow("id", "bigint", "bigint", { nullable: "NO", columnKey: "PRI", extra: "auto_increment", precision: 19, scale: 0 }),
    colRow("username", "varchar", "varchar(255)", { length: 255, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" }),
    colRow("bio", "text", "text", { length: 65535, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" }),
    colRow("is_active", "tinyint", "tinyint(1)", { defaultValue: "0", precision: 3, scale: 0 }),
    colRow("score", "int", "int", { defaultValue: "0", precision: 10, scale: 0 }),
    colRow("created_at", "timestamp", "timestamp"),
    colRow("settings", "json", "json"),
    colRow("role", "enum", "enum('ROLE_USER','ROLE_ADMIN')", { length: 10, defaultValue: "ROLE_USER", charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" }),
    colRow("price", "decimal", "decimal(10,2)", { precision: 10, scale: 2 }),
    colRow("notes", "mediumtext", "mediumtext", { length: 16777215, charset: "utf8mb4", collation: "utf8mb4_0900_ai_ci" })
  ]
  // MySQL 5.7 / 8.0 before 8.0.19: display widths
  const mysql57 = mysql8.map((r) => {
    const widths: Record<string, string> = { id: "bigint(20)", score: "int(11)" }
    return widths[r.name] ? { ...r, columnType: widths[r.name] } : r
  })
  // MariaDB: display widths, quoted defaults, NULL as text, JSON as longtext + json_valid check
  const mariadb = mysql57.map((r) => {
    if (r.name === "settings") {
      return { ...r, type: "longtext", columnType: "longtext", length: 4294967295, charset: "utf8mb4", collation: "utf8mb4_bin", defaultValue: "NULL" }
    }
    const defaults: Record<string, string> = { is_active: "0", score: "0", role: "'ROLE_USER'" }
    return { ...r, defaultValue: defaults[r.name] ?? (r.nullable === "YES" ? "NULL" : null) }
  })

  for (const [label, rows, checks] of [
    ["MySQL 8", mysql8, "unsupported"],
    ["MySQL 5.7 (display widths)", mysql57, "unsupported"],
    ["MariaDB (JSON as longtext + json_valid)", mariadb, [{ name: "settings", clause: "json_valid(`settings`)" }]]
  ] as const) {
    it(label, async () => {
      const current = await new SchemaIntrospector(fakeConnection("account", rows as Any, checks as Any)).getCurrentSchema()
      const diff = new SchemaDiffer().diff(current, schemaOf(accountEntity()))
      assert.deepStrictEqual(diff.columnsToModify, [], JSON.stringify(diff.columnsToModify, null, 1))
      assert.deepStrictEqual(diff.columnsToAdd, [])
      assert.deepStrictEqual(diff.columnsToRemove, [])
      assert.strictEqual(diff.isEmpty(), true)
    })
  }

  it("the introspector reads the full definition", async () => {
    const rows = [
      colRow("title", "varchar", "varchar(120)", {
        length: 120,
        nullable: "NO",
        defaultValue: "x",
        charset: "utf8mb4",
        collation: "utf8mb4_bin",
        comment: "Shown in lists"
      }),
      colRow("hits", "int", "int unsigned", { precision: 10, scale: 0 }),
      colRow("updated_at", "timestamp", "timestamp", { extra: "DEFAULT_GENERATED on update CURRENT_TIMESTAMP", defaultValue: "CURRENT_TIMESTAMP" }),
      colRow("status", "enum", "enum('it''s','b')", {})
    ]
    const table = (await new SchemaIntrospector(fakeConnection("post", rows)).getCurrentSchema()).getTable("post")
    const byName = Object.fromEntries(table.columns.map((c: Any) => [c.name, c]))
    assert.strictEqual(byName.title.length, 120)
    assert.strictEqual(byName.title.nullable, false)
    assert.strictEqual(byName.title.charset, "utf8mb4")
    assert.strictEqual(byName.title.collation, "utf8mb4_bin")
    assert.strictEqual(byName.title.comment, "Shown in lists")
    assert.strictEqual(byName.hits.unsigned, true)
    assert.strictEqual(byName.updated_at.onUpdate, "CURRENT_TIMESTAMP")
    assert.deepStrictEqual(byName.status.enumValues, ["it's", "b"])
  })
})

// ---- MODIFY COLUMN ---------------------------------------------------------------------------------------------

const post = (columns: Any[], extra: Any = {}) => ({ name: "post", columns, indexes: [], foreignKeys: [], ...extra })
const pk = { name: "id", type: "bigint", primary: true, nullable: false, autoIncrement: true, unique: false }
const title = (extra: Any = {}) => ({
  name: "title",
  type: "varchar",
  length: 100,
  nullable: false,
  primary: false,
  unique: false,
  autoIncrement: false,
  ...extra
})
const diffOf = (current: Any, desired: Any) => new SchemaDiffer().diff(schemaOf(...[current].flat()), schemaOf(...[desired].flat()))

describe("MODIFY COLUMN with the full definition", () => {
  const dbTitle = title({ charset: "utf8mb4", collation: "utf8mb4_bin", comment: "Shown in lists" })

  it("a longer varchar: MODIFY restating charset, collation, nullability and comment; not destructive", () => {
    const diff = diffOf(post([pk, dbTitle]), post([pk, title({ length: 255 })]))
    assert.deepStrictEqual(up(diff), [
      "ALTER TABLE `post` MODIFY COLUMN `title` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Shown in lists'"
    ])
    assert.strictEqual(diff.isDestructive(), false)
  })

  it("down() restores the previous definition", () => {
    const diff = diffOf(post([pk, dbTitle]), post([pk, title({ length: 255 })]))
    assert.deepStrictEqual(down(diff), [
      "ALTER TABLE `post` MODIFY COLUMN `title` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Shown in lists'"
    ])
  })

  it("several changes of one column: one MODIFY", () => {
    const diff = diffOf(post([pk, title({ nullable: true })]), post([pk, title({ length: 150, default: "untitled" })]))
    const sql = up(diff)
    assert.strictEqual(sql.length, 1)
    assert.strictEqual(sql[0], "ALTER TABLE `post` MODIFY COLUMN `title` VARCHAR(150) NOT NULL DEFAULT 'untitled'")
  })

  it("a default change only: MODIFY, not destructive", () => {
    const diff = diffOf(post([pk, title({ default: "a" })]), post([pk, title({ default: "b" })]))
    assert.deepStrictEqual(up(diff), ["ALTER TABLE `post` MODIFY COLUMN `title` VARCHAR(100) NOT NULL DEFAULT 'b'"])
    assert.strictEqual(diff.isDestructive(), false)
  })

  it("ON UPDATE CURRENT_TIMESTAMP and UNSIGNED, which entities don't model, are restated", () => {
    const stamp = { name: "updated_at", type: "timestamp", nullable: true, primary: false, unique: false, autoIncrement: false }
    const hits = { name: "hits", type: "int", nullable: true, primary: false, unique: false, autoIncrement: false }
    const diff = diffOf(
      post([pk, { ...stamp, onUpdate: "CURRENT_TIMESTAMP" }, { ...hits, unsigned: true, default: 0 }]),
      post([pk, { ...stamp, default: "CURRENT_TIMESTAMP" }, { ...hits, default: 1 }])
    )
    assert.deepStrictEqual(up(diff), [
      "ALTER TABLE `post` MODIFY COLUMN `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP",
      "ALTER TABLE `post` MODIFY COLUMN `hits` INT UNSIGNED NULL DEFAULT 1"
    ])
  })

  it("an auto-increment primary key keeps AUTO_INCREMENT", () => {
    const diff = diffOf(post([{ ...pk, type: "int" }]), post([pk]))
    assert.deepStrictEqual(up(diff), ["ALTER TABLE `post` MODIFY COLUMN `id` BIGINT NOT NULL AUTO_INCREMENT"])
  })

  it("the summary notes that MODIFY can rebuild the table and lock writes", () => {
    const diff = diffOf(post([pk, dbTitle]), post([pk, title({ length: 255 })]))
    assert.match(summaryOf(diff), /rebuild the table and lock writes/i)
  })
})

// ---- narrowing changes ---------------------------------------------------------------------------------------------

describe("narrowing changes are destructive, with the query that finds the rows in the way", () => {
  const column = (name: string, extra: Any) => ({ name, nullable: true, primary: false, unique: false, autoIncrement: false, ...extra })
  const cases: [string, Any, Any, RegExp | null][] = [
    ["a shorter varchar", column("c", { type: "varchar", length: 255 }), column("c", { type: "varchar", length: 50 }), /SELECT COUNT\(\*\) FROM `post` WHERE CHAR_LENGTH\(`c`\) > 50/],
    ["NULL to NOT NULL", column("c", { type: "varchar", length: 50 }), column("c", { type: "varchar", length: 50, nullable: false }), /SELECT COUNT\(\*\) FROM `post` WHERE `c` IS NULL/],
    ["a smaller integer type", column("c", { type: "bigint" }), column("c", { type: "int" }), /WHERE `c` NOT BETWEEN -2147483648 AND 2147483647/],
    // UNSIGNED comes from the database and is restated: the target is SMALLINT UNSIGNED
    ["a smaller unsigned integer type (unsigned kept)", column("c", { type: "int", unsigned: true }), column("c", { type: "smallint" }), /WHERE `c` NOT BETWEEN 0 AND 65535/],
    ["a lower decimal scale", column("c", { type: "decimal", precision: 10, scale: 4 }), column("c", { type: "decimal", precision: 10, scale: 2 }), /WHERE `c` <> ROUND\(`c`, 2\)/],
    ["enum values removed", column("c", { type: "enum", enumValues: ["A", "B", "C"] }), column("c", { type: "enum", enumValues: ["A", "B"] }), /WHERE `c` IN \('C'\)/],
    ["to JSON", column("c", { type: "text" }), column("c", { type: "json" }), /WHERE `c` IS NOT NULL AND NOT JSON_VALID\(`c`\)/],
    ["another type family (varchar to int)", column("c", { type: "varchar", length: 20 }), column("c", { type: "int" }), null]
  ]
  for (const [label, from, to, query] of cases) {
    it(label, () => {
      const diff = diffOf(post([pk, from]), post([pk, to]))
      assert.strictEqual(diff.isDestructive(), true)
      const summary = summaryOf(diff)
      assert.match(summary, /post\.c/)
      if (query) assert.match(summary, query)
      else assert.match(summary, /can't be checked by one query/)
      assert.match(summary, /strict mode/i)
    })
  }

  it("widening changes are not destructive (longer, bigger, NOT NULL to NULL, enum value added, varchar to text)", () => {
    const widen: [Any, Any][] = [
      [column("c", { type: "varchar", length: 50 }), column("c", { type: "varchar", length: 255 })],
      [column("c", { type: "int" }), column("c", { type: "bigint" })],
      [column("c", { type: "int", nullable: false }), column("c", { type: "int", nullable: true })],
      [column("c", { type: "enum", enumValues: ["A"] }), column("c", { type: "enum", enumValues: ["A", "B"] })],
      [column("c", { type: "varchar", length: 255 }), column("c", { type: "text" })],
      [column("c", { type: "decimal", precision: 8, scale: 2 }), column("c", { type: "decimal", precision: 12, scale: 2 })]
    ]
    for (const [from, to] of widen) {
      const diff = diffOf(post([pk, from]), post([pk, to]))
      assert.strictEqual(diff.columnsToModify.length > 0, true, JSON.stringify(to))
      assert.strictEqual(diff.isDestructive(), false, JSON.stringify([from, to]))
    }
  })
})

// ---- foreign keys --------------------------------------------------------------------------------------------------

describe("foreign keys around a changed column", () => {
  const user = (idType: string) => ({ name: "user", columns: [{ ...pk, type: idType }], indexes: [], foreignKeys: [] })
  const article = (ownerType: string, ownerNullable = true) => ({
    name: "article",
    columns: [pk, { name: "owner", type: ownerType, nullable: ownerNullable, primary: false, unique: false, autoIncrement: false }],
    indexes: [{ name: "fk_article_owner", columns: ["owner"], unique: false, type: "BTREE" }],
    foreignKeys: [{ name: "fk_article_owner", column: "owner", referencedTable: "user", referencedColumn: "id", onUpdate: "CASCADE", onDelete: "RESTRICT" }]
  })

  it("a changed referencing column: drop the key, MODIFY, add it back", () => {
    const diff = diffOf([user("bigint"), article("bigint")], [user("bigint"), article("bigint", false)])
    assert.deepStrictEqual(up(diff), [
      "ALTER TABLE `article` DROP FOREIGN KEY `fk_article_owner`",
      "ALTER TABLE `article` MODIFY COLUMN `owner` BIGINT NOT NULL",
      "ALTER TABLE `article` ADD CONSTRAINT `fk_article_owner` FOREIGN KEY (`owner`) REFERENCES `user` (`id`) ON UPDATE CASCADE ON DELETE RESTRICT"
    ])
    assert.deepStrictEqual(down(diff), [
      "ALTER TABLE `article` DROP FOREIGN KEY `fk_article_owner`",
      "ALTER TABLE `article` MODIFY COLUMN `owner` BIGINT NULL",
      "ALTER TABLE `article` ADD CONSTRAINT `fk_article_owner` FOREIGN KEY (`owner`) REFERENCES `user` (`id`) ON UPDATE CASCADE ON DELETE RESTRICT"
    ])
  })

  it("a referenced column and its referencing columns changing together: keys dropped, both modified, keys added back", () => {
    const diff = diffOf([user("int"), article("int")], [user("bigint"), article("bigint")])
    const sql = up(diff)
    assert.strictEqual(sql[0], "ALTER TABLE `article` DROP FOREIGN KEY `fk_article_owner`")
    assert.ok(sql.includes("ALTER TABLE `user` MODIFY COLUMN `id` BIGINT NOT NULL AUTO_INCREMENT"), sql.join("\n"))
    assert.ok(sql.includes("ALTER TABLE `article` MODIFY COLUMN `owner` BIGINT NULL"), sql.join("\n"))
    assert.strictEqual(sql[sql.length - 1], "ALTER TABLE `article` ADD CONSTRAINT `fk_article_owner` FOREIGN KEY (`owner`) REFERENCES `user` (`id`) ON UPDATE CASCADE ON DELETE RESTRICT")
  })

  it("a referenced column changing type alone is refused, listing every referencing column and the type to take", () => {
    const comment = {
      name: "comment",
      columns: [pk, { name: "author", type: "int", nullable: true, primary: false, unique: false, autoIncrement: false }],
      indexes: [],
      foreignKeys: [{ name: "fk_comment_author", column: "author", referencedTable: "user", referencedColumn: "id", onUpdate: "CASCADE", onDelete: "CASCADE" }]
    }
    assert.throws(
      () => diffOf([user("int"), article("int"), comment], [user("bigint"), article("int"), comment]),
      (error: Any) =>
        /user\.id/.test(error.message) &&
        /article\.owner.*BIGINT/.test(error.message) &&
        /comment\.author.*BIGINT/.test(error.message)
    )
  })
})

// ---- renames ---------------------------------------------------------------------------------------------------

describe("confirmed renames: CHANGE COLUMN", () => {
  const before = () => ({
    name: "member",
    columns: [
      pk,
      { name: "mail", type: "varchar", length: 255, nullable: false, primary: false, unique: true, autoIncrement: false, charset: "utf8mb4", collation: "utf8mb4_bin" },
      { name: "team", type: "bigint", nullable: true, primary: false, unique: false, autoIncrement: false }
    ],
    indexes: [
      { name: "idx_member_mail", columns: ["mail"], unique: true, type: "BTREE" },
      { name: "fk_member_team", columns: ["team"], unique: false, type: "BTREE" }
    ],
    foreignKeys: [{ name: "fk_member_team", column: "team", referencedTable: "team", referencedColumn: "id", onUpdate: "CASCADE", onDelete: "SET NULL" }]
  })
  const after = () => ({
    name: "member",
    columns: [
      pk,
      { name: "email", type: "varchar", length: 255, nullable: false, primary: false, unique: true, autoIncrement: false },
      { name: "team_id", type: "bigint", nullable: true, primary: false, unique: false, autoIncrement: false }
    ],
    indexes: [
      { name: "idx_member_email", columns: ["email"], unique: true, type: "BTREE" },
      { name: "fk_member_team_id", columns: ["team_id"], unique: false, type: "BTREE" }
    ],
    foreignKeys: [{ name: "fk_member_team_id", column: "team_id", referencedTable: "team", referencedColumn: "id", onUpdate: "CASCADE", onDelete: "SET NULL" }]
  })
  const team = { name: "team", columns: [pk], indexes: [], foreignKeys: [] }

  /** The diff once the developer confirmed both renames (what make:migration's prompt keeps) */
  const confirmed = () => {
    const diff = diffOf([team, before()], [team, after()])
    const renames = diff.columnsToRename.map((r: Any) => `${r.from}>${r.to}`).sort()
    assert.deepStrictEqual(renames, ["mail>email", "team>team_id"])
    return diff
  }

  it("CHANGE COLUMN with the full definition; indexes and foreign keys follow (no index or key SQL)", () => {
    const sql = up(confirmed())
    assert.ok(sql.includes("ALTER TABLE `member` CHANGE COLUMN `mail` `email` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL"), sql.join("\n"))
    assert.ok(sql.some((s) => s.startsWith("ALTER TABLE `member` CHANGE COLUMN `team` `team_id` BIGINT NULL")), sql.join("\n"))
    assert.ok(!sql.some((s) => /INDEX/.test(s)), sql.join("\n"))
    assert.ok(!sql.some((s) => /ADD CONSTRAINT|DROP FOREIGN KEY/.test(s) && !/fk_member_team/.test(s)), sql.join("\n"))
    assert.ok(!sql.some((s) => /DROP COLUMN|ADD COLUMN/.test(s)), sql.join("\n"))
  })

  it("down() renames back with the previous definition", () => {
    const sql = down(confirmed())
    assert.ok(sql.includes("ALTER TABLE `member` CHANGE COLUMN `email` `mail` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL"), sql.join("\n"))
  })

  it("after the rename, a second diff finds nothing (index and key names kept from before)", () => {
    // The database after up(): columns renamed, index / key names unchanged, their columns renamed
    const renamed = before()
    renamed.columns[1].name = "email"
    renamed.columns[2].name = "team_id"
    renamed.indexes = [
      { name: "idx_member_mail", columns: ["email"], unique: true, type: "BTREE" },
      { name: "fk_member_team", columns: ["team_id"], unique: false, type: "BTREE" }
    ]
    renamed.foreignKeys = [{ name: "fk_member_team", column: "team_id", referencedTable: "team", referencedColumn: "id", onUpdate: "CASCADE", onDelete: "SET NULL" }]
    const diff = diffOf([team, renamed], [team, after()])
    assert.strictEqual(diff.isEmpty(), true, JSON.stringify(diff, null, 1))
  })

  it("diffed again without a rejected rename, the new column gets its own unique index", () => {
    const diff = new SchemaDiffer().diff(schemaOf(team, before()), schemaOf(team, after()), { rejectedColumnRenames: ["member.mail>email"] })
    assert.deepStrictEqual(diff.columnsToRename.map((r: Any) => r.from), ["team"])
    assert.deepStrictEqual(diff.columnsToRemove.map((c: Any) => c.column), ["mail"])
    assert.deepStrictEqual(diff.columnsToAdd.map((c: Any) => c.column.name), ["email"])
    assert.ok(diff.indexesToAdd.some((i: Any) => i.index.unique && i.index.columns.join() === "email"), JSON.stringify(diff.indexesToAdd))
  })

  it("a rejected rename is a drop + add (and destructive)", async () => {
    const diff = diffOf([team, before()], [team, after()])
    const generator = new MigrationGenerator(null) as Any
    generator.askYesNo = async () => false
    await generator.promptForRenameConfirmation(diff)
    assert.deepStrictEqual(diff.columnsToRename, [])
    assert.deepStrictEqual(diff.columnsToRemove.map((c: Any) => c.column).sort(), ["mail", "team"])
    assert.deepStrictEqual(diff.columnsToAdd.map((c: Any) => c.column.name).sort(), ["email", "team_id"])
    assert.strictEqual(diff.isDestructive(), true)
  })
})
