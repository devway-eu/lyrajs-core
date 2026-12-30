import "reflect-metadata"

import { after, describe, it } from "node:test"
import assert from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"

import mysql from "mysql2/promise"

import { SchemaDiffer } from "../src/orm/migration/differ/SchemaDiffer.ts"
import { MigrationGenerator } from "../src/orm/migration/generator/MigrationGenerator.ts"
import { SchemaIntrospector } from "../src/orm/migration/introspector/SchemaIntrospector.ts"
import { DatabaseSchema } from "../src/orm/migration/interfaces/DatabaseSchema.ts"
import { EntitySchemaBuilder } from "../src/orm/migration/builder/EntitySchemaBuilder.ts"
import { Column, Table } from "../src/orm/decorator/index.ts"
import { primeAuthCacheBefore } from "./helpers/engines.ts"
import { enterTmpProject } from "./helpers/tmpProject.ts"
import type { IndexDefinition, TableDefinition } from "../src/orm/migration/interfaces/types.ts"

/**
 * F12 on real servers: runs the generated migrations on MySQL / MariaDB.
 * Skipped unless LYRA_TEST_DB_URLS lists servers (comma separated), e.g. MySQL 8.0, MariaDB 10.5 / 11.4, MySQL 5.7:
 *   LYRA_TEST_DB_URLS="mysql://root:test@127.0.0.1:33080,mysql://root:test@127.0.0.1:33105,mysql://root:test@127.0.0.1:33114,mysql://root:test@127.0.0.1:33057"
 * Each run creates and drops its own database (lyra_f12_<random>).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const urls = (process.env.LYRA_TEST_DB_URLS || "").split(",").map((u) => u.trim()).filter(Boolean)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lyra-f12-engines-"))

after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

const idx = (name: string, columns: string[], unique: boolean): IndexDefinition => ({ name, columns, unique, type: "BTREE" })
const pk = { name: "id", type: "bigint", primary: true, nullable: false, autoIncrement: true }
const fk = (table: string, column: string, referencedTable: string) => ({
  name: `fk_${table}_${column}`,
  column,
  referencedTable,
  referencedColumn: "id",
  onUpdate: "CASCADE",
  onDelete: "RESTRICT"
})

/** The entities: what EntitySchemaBuilder builds for them */
const desiredTables = (): TableDefinition[] => [
  { name: "profile", columns: [pk] as Any, indexes: [], foreignKeys: [] },
  {
    name: "user",
    columns: [
      pk,
      { name: "email", type: "varchar", length: 255, nullable: false, unique: true },
      { name: "nickname", type: "varchar", length: 255, nullable: true },
      { name: "profile", type: "bigint", nullable: true, unique: true }
    ] as Any,
    indexes: [idx("idx_user_email", ["email"], true), idx("idx_user_profile", ["profile"], true), idx("fk_user_profile", ["profile"], false)],
    foreignKeys: [fk("user", "profile", "profile")] as Any
  },
  {
    // one-to-one whose only indexes in the old database are the duplicate pair
    name: "passport",
    columns: [pk, { name: "owner", type: "bigint", nullable: true, unique: true }] as Any,
    indexes: [idx("idx_passport_owner", ["owner"], true), idx("fk_passport_owner", ["owner"], false)],
    foreignKeys: [fk("passport", "owner", "user")] as Any
  },
  {
    // the only index the foreign key can use is replaced (same name, new definition)
    name: "comment",
    columns: [pk, { name: "post", type: "bigint", nullable: true }] as Any,
    indexes: [idx("fk_comment_post", ["post"], false)],
    foreignKeys: [fk("comment", "post", "user")] as Any
  }
]

/** The database as the old generator left it (inline UNIQUE + idx_*), plus an undeclared unique index */
const LEGACY_SQL = [
  "CREATE TABLE `profile` (`id` BIGINT AUTO_INCREMENT NOT NULL, PRIMARY KEY (`id`))",
  "CREATE TABLE `user` (`id` BIGINT AUTO_INCREMENT NOT NULL, `email` VARCHAR(255) NOT NULL UNIQUE, `nickname` VARCHAR(255), `profile` BIGINT UNIQUE, PRIMARY KEY (`id`))",
  "ALTER TABLE `user` ADD UNIQUE INDEX `idx_user_email` (`email`)",
  "ALTER TABLE `user` ADD UNIQUE INDEX `idx_user_profile` (`profile`)",
  "ALTER TABLE `user` ADD INDEX `fk_user_profile` (`profile`)",
  "ALTER TABLE `user` ADD UNIQUE INDEX `nickname` (`nickname`)",
  "ALTER TABLE `user` ADD CONSTRAINT `fk_user_profile` FOREIGN KEY (`profile`) REFERENCES `profile` (`id`) ON UPDATE CASCADE ON DELETE RESTRICT",
  "CREATE TABLE `passport` (`id` BIGINT AUTO_INCREMENT NOT NULL, `owner` BIGINT UNIQUE, PRIMARY KEY (`id`))",
  "ALTER TABLE `passport` ADD UNIQUE INDEX `idx_passport_owner` (`owner`)",
  "ALTER TABLE `passport` ADD CONSTRAINT `fk_passport_owner` FOREIGN KEY (`owner`) REFERENCES `user` (`id`) ON UPDATE CASCADE ON DELETE RESTRICT",
  "CREATE TABLE `comment` (`id` BIGINT AUTO_INCREMENT NOT NULL, `post` BIGINT, PRIMARY KEY (`id`))",
  "ALTER TABLE `comment` ADD INDEX `fk_comment_post` (`post`, `id`)",
  "ALTER TABLE `comment` ADD CONSTRAINT `fk_comment_post` FOREIGN KEY (`post`) REFERENCES `user` (`id`) ON UPDATE CASCADE ON DELETE RESTRICT"
]

const schemaOf = (tables: TableDefinition[]) => {
  const schema = new DatabaseSchema()
  tables.forEach((t) => schema.addTable(t))
  return schema
}

let migrationCount = 0
/** Generates the migration file for current → desired, imports it and returns an instance */
const generateMigration = async (connection: Any, desired: TableDefinition[], serverVersion?: string) => {
  const current = await new SchemaIntrospector(connection).getCurrentSchema()
  const diff = new SchemaDiffer().diff(current, schemaOf(desired))
  const className = `Migration_${++migrationCount}`
  const generator = new MigrationGenerator(null) as Any
  generator.serverVersion = serverVersion
  const content = generator.buildMigrationClass(className, migrationCount, diff) as string
  const file = path.join(tmpDir, `${className}_${Math.random().toString(36).slice(2)}.ts`)
  fs.writeFileSync(file, content)
  const module = await import(pathToFileURL(file).href)
  return { diff, migration: new module[className](), content }
}

const uniqueIndexes = async (connection: Any, table: string) => {
  const schema = await new SchemaIntrospector(connection).getCurrentSchema()
  return schema
    .getTable(table)!
    .indexes.filter((i: IndexDefinition) => i.unique)
    .map((i: IndexDefinition) => `${i.name}(${i.columns.join(",")})`)
    .sort()
}

const rejectsDuplicate = async (promise: Promise<unknown>) => {
  await assert.rejects(promise, (error: Any) => error.code === "ER_DUP_ENTRY")
}

/** The entity of the 2.5.1 baseline (same as tests/ColumnChanges.test.ts), built by the real builder */
const accountTable = (): TableDefinition => {
  class Account {}
  Column({ type: "bigint", pk: true })(Account.prototype, "id")
  Column({ type: "varchar", size: 255 })(Account.prototype, "username")
  Column({ type: "text", nullable: true })(Account.prototype, "bio")
  Column({ type: "bool", default: false })(Account.prototype, "is_active")
  Column({ type: "int", default: 0 })(Account.prototype, "score")
  Column({ type: "timestamp" })(Account.prototype, "created_at")
  Column({ type: "json", nullable: true })(Account.prototype, "settings")
  Column({ type: "enum", enumValues: ["ROLE_USER", "ROLE_ADMIN"], default: "ROLE_USER" })(Account.prototype, "role")
  Column({ type: "decimal", size: "10,2" })(Account.prototype, "price")
  Column({ type: "mediumtext", nullable: true })(Account.prototype, "notes")
  Table()(Account)
  return (new EntitySchemaBuilder() as Any).buildTableDefinition(Account)
}

/**
 * The Repository and its db pool, imported from a temporary project (Database.ts reads config/database.yaml when
 * imported). The pool never connects: the tests replace db.query with a real server's.
 */
let orm: Any = null
const loadOrm = async () => {
  if (orm) return orm
  const leave = enterTmpProject()
  try {
    const { Repository } = await import("../src/orm/Repository.ts")
    const { db } = await import("../src/orm/Database.ts")
    orm = { Repository, Column, Table, db }
  } finally {
    leave()
  }
  return orm
}

/** Every column's full definition, to compare a table before up() and after down() */
const columnSnapshot = async (connection: Any, tables: string[]) => {
  const [rows] = (await connection.query(
    "SELECT TABLE_NAME AS t, COLUMN_NAME AS c, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def, " +
      "EXTRA AS extra, COLLATION_NAME AS collation, COLUMN_COMMENT AS comment FROM information_schema.COLUMNS " +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?) ORDER BY TABLE_NAME, ORDINAL_POSITION",
    [tables]
  )) as Any
  return rows.map((r: Any) => ({ ...r, extra: String(r.extra).replace(/DEFAULT_GENERATED\s*/i, "").trim() }))
}

primeAuthCacheBefore(urls)

for (const url of urls) {
  describe(`F12 on ${url.replace(/\/\/[^@]*@/, "//")}`, () => {
    it("legacy duplicates: up keeps idx_*, uniqueness holds, FKs stay; down restores; up again", async () => {
      const server = await mysql.createConnection(url)
      const [[{ version }]] = (await server.query("SELECT VERSION() AS version")) as Any
      const database = `lyra_f12_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)

      try {
        for (const sql of LEGACY_SQL) await connection.query(sql)

        const { diff, migration, content } = await generateMigration(connection, desiredTables())
        assert.strictEqual(diff.isDestructive(), true, "nickname (undeclared unique) is dropped: destructive")
        assert.deepStrictEqual(
          diff.indexesToRemove.map((r: Any) => `${r.table}.${r.index}:${r.reason}`).sort(),
          ["comment.fk_comment_post:replaced", "passport.owner:duplicate", "user.email:duplicate", "user.nickname:not_declared", "user.profile:duplicate"]
        )

        await migration.up(connection)

        assert.deepStrictEqual(await uniqueIndexes(connection, "user"), ["idx_user_email(email)", "idx_user_profile(profile)"], `${version}\n${content}`)
        assert.deepStrictEqual(await uniqueIndexes(connection, "passport"), ["idx_passport_owner(owner)"])

        // uniqueness still enforced
        await connection.query("INSERT INTO `profile` (`id`) VALUES (1)")
        await connection.query("INSERT INTO `user` (`id`, `email`, `profile`) VALUES (1, 'a@example.com', 1)")
        await rejectsDuplicate(connection.query("INSERT INTO `user` (`email`) VALUES ('a@example.com')"))
        await rejectsDuplicate(connection.query("INSERT INTO `user` (`email`, `profile`) VALUES ('b@example.com', 1)"))
        await connection.query("INSERT INTO `passport` (`owner`) VALUES (1)")
        await rejectsDuplicate(connection.query("INSERT INTO `passport` (`owner`) VALUES (1)"))
        // foreign keys still enforced
        await assert.rejects(connection.query("INSERT INTO `comment` (`post`) VALUES (999)"), (e: Any) => e.code === "ER_NO_REFERENCED_ROW_2")

        // nothing left to do for indexes
        const again = await generateMigration(connection, desiredTables())
        assert.deepStrictEqual(again.diff.indexesToAdd, [])
        assert.deepStrictEqual(again.diff.indexesToRemove, [])

        // down puts the old indexes back, up works again
        await connection.query("DELETE FROM `passport`")
        await connection.query("DELETE FROM `user`")
        await migration.down(connection)
        assert.deepStrictEqual(await uniqueIndexes(connection, "user"), [
          "email(email)",
          "idx_user_email(email)",
          "idx_user_profile(profile)",
          "nickname(nickname)",
          "profile(profile)"
        ])
        await migration.up(connection)
        assert.deepStrictEqual(await uniqueIndexes(connection, "user"), ["idx_user_email(email)", "idx_user_profile(profile)"])
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("F16: column defaults are created from their type, applied, and not reported as changed afterwards", async () => {
      const server = await mysql.createConnection(url)
      const [[{ version }]] = (await server.query("SELECT VERSION() AS version")) as Any
      const database = `lyra_f16_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)
      const { supportsExpressionDefaults } = await import("../src/orm/migration/generator/columnDefault.ts")

      const settingsTable = (withJson: boolean): TableDefinition => ({
        name: "setting",
        columns: [
          pk,
          { name: "is_pinned", type: "bool", nullable: false, default: true },
          { name: "is_archived", type: "bool", nullable: false, default: false },
          { name: "position", type: "int", nullable: false, default: 0 },
          { name: "title", type: "varchar", length: 255, nullable: false, default: "it's `x` ${y} a\\b" },
          { name: "status", type: "enum", nullable: false, default: "DRAFT", enumValues: ["DRAFT", "PUBLISHED"] },
          { name: "created_at", type: "timestamp", nullable: false, default: "CURRENT_TIMESTAMP" },
          ...(withJson ? [{ name: "prefs", type: "json", nullable: true, default: { theme: "dark" } }] : [])
        ] as Any,
        indexes: [],
        foreignKeys: []
      })

      try {
        const modern = supportsExpressionDefaults(version)
        if (!modern) {
          await assert.rejects(() => generateMigration(connection, [settingsTable(true)], version), /setting\.prefs.*MySQL 8\.0\.13/)
        }
        const tables = [settingsTable(modern)]
        const { migration, content } = await generateMigration(connection, tables, version)
        await migration.up(connection)

        await connection.query("INSERT INTO `setting` () VALUES ()")
        const [[row]] = (await connection.query("SELECT * FROM `setting`")) as Any
        assert.strictEqual(Number(row.is_pinned), 1, content)
        assert.strictEqual(Number(row.is_archived), 0)
        assert.strictEqual(row.position, 0)
        assert.strictEqual(row.title, "it's `x` ${y} a\\b")
        assert.strictEqual(row.status, "DRAFT")
        assert.ok(row.created_at instanceof Date)
        if (modern) {
          const prefs = typeof row.prefs === "string" ? JSON.parse(row.prefs) : row.prefs
          assert.deepStrictEqual(prefs, { theme: "dark" })
        }

        const again = await generateMigration(connection, tables, version)
        const defaultChanges = again.diff.columnsToModify.filter((c: Any) => c.changeType === "DEFAULT_CHANGE")
        assert.deepStrictEqual(defaultChanges, [], `${version}: ${JSON.stringify(defaultChanges)}`)
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("I6: a composite unique index refuses a duplicate pair; the summary's query finds existing duplicates", async () => {
      const server = await mysql.createConnection(url)
      const database = `lyra_i6_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)
      const { isUniqueViolation } = await import("../src/orm/uniqueViolation.ts")

      const contact = (indexes: IndexDefinition[]): TableDefinition => ({
        name: "contact",
        columns: [pk, { name: "requester", type: "bigint", nullable: false }, { name: "addressee", type: "bigint", nullable: false }] as Any,
        indexes,
        foreignKeys: []
      })
      const pair = idx("idx_contact_requester_addressee", ["requester", "addressee"], true)

      try {
        // Existing table with a duplicated pair: adding the index fails until it's cleaned
        await (await generateMigration(connection, [contact([])])).migration.up(connection)
        await connection.query("INSERT INTO `contact` (`requester`, `addressee`) VALUES (1, 2), (1, 2), (1, 3)")
        const adding = await generateMigration(connection, [contact([pair])])
        await assert.rejects(adding.migration.up(connection), (e: Any) => e.code === "ER_DUP_ENTRY")

        const [duplicates] = (await connection.query(
          "SELECT `requester`, `addressee`, COUNT(*) AS `rows` FROM `contact` WHERE `requester` IS NOT NULL AND `addressee` IS NOT NULL GROUP BY `requester`, `addressee` HAVING COUNT(*) > 1"
        )) as Any
        assert.deepStrictEqual(duplicates.map((r: Any) => [Number(r.requester), Number(r.addressee), Number(r.rows)]), [[1, 2, 2]])

        await connection.query("DELETE FROM `contact` WHERE `id` = 2")
        await adding.migration.up(connection)

        await connection.query("INSERT INTO `contact` (`requester`, `addressee`) VALUES (2, 1)") // other order: another pair
        const error = await connection.query("INSERT INTO `contact` (`requester`, `addressee`) VALUES (1, 2)").then(
          () => null,
          (e: unknown) => e
        )
        assert.ok(error, "duplicate pair accepted")
        assert.strictEqual(isUniqueViolation(error, "idx_contact_requester_addressee"), true, String((error as Any)?.message))
        assert.strictEqual(isUniqueViolation(error, "idx_other"), false)
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("F27: a database made by 2.5.1's generator gives an empty column diff", async () => {
      const server = await mysql.createConnection(url)
      const database = `lyra_f27a_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)
      try {
        // Exactly what 2.5.1's generator wrote for this entity (types upper-cased, no NULL keyword, quoted defaults)
        await connection.query(
          "CREATE TABLE IF NOT EXISTS `account` (`id` BIGINT AUTO_INCREMENT NOT NULL, `username` VARCHAR(255), `bio` TEXT, " +
            "`is_active` BOOL DEFAULT '0', `score` INT DEFAULT '0', `created_at` TIMESTAMP, `settings` JSON, " +
            "`role` ENUM('ROLE_USER', 'ROLE_ADMIN') DEFAULT 'ROLE_USER', `price` DECIMAL(10,2), `notes` MEDIUMTEXT, PRIMARY KEY (`id`))"
        )
        const { diff } = await generateMigration(connection, [accountTable()])
        const changed = [...new Set(diff.columnsToModify.map((c: Any) => c.column))]
        // MariaDB < 10.10 (explicit_defaults_for_timestamp off): 2.5.1's TIMESTAMP without NULL became NOT NULL with an
        // automatic default, a real difference with the entity (nullable): the only change allowed there
        const [[{ explicit }]] = (await connection.query("SELECT @@explicit_defaults_for_timestamp AS explicit")) as Any
        const allowed = Number(explicit) === 1 ? [] : ["created_at"]
        assert.deepStrictEqual(changed.filter((c) => !allowed.includes(c as string)), [], JSON.stringify(diff.columnsToModify, null, 1))
        assert.deepStrictEqual(diff.columnsToAdd, [])
        assert.deepStrictEqual(diff.columnsToRemove, [])
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("F27: MODIFY / CHANGE COLUMN applied, keys and indexes follow, nothing left after up(), down() restores", async () => {
      const server = await mysql.createConnection(url)
      const database = `lyra_f27b_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)
      try {
        await connection.query("CREATE TABLE `team` (`id` INT AUTO_INCREMENT NOT NULL, PRIMARY KEY (`id`))")
        await connection.query(
          "CREATE TABLE `member` (`id` BIGINT AUTO_INCREMENT NOT NULL, " +
            "`mail` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Login', " +
            "`nick` VARCHAR(50) NULL, `status` VARCHAR(20) NOT NULL DEFAULT 'new', `team` INT NULL, PRIMARY KEY (`id`))"
        )
        await connection.query("ALTER TABLE `member` ADD UNIQUE INDEX `idx_member_mail` (`mail`)")
        await connection.query("ALTER TABLE `member` ADD INDEX `fk_member_team` (`team`)")
        await connection.query(
          "ALTER TABLE `member` ADD CONSTRAINT `fk_member_team` FOREIGN KEY (`team`) REFERENCES `team` (`id`) ON UPDATE CASCADE ON DELETE SET NULL"
        )
        await connection.query("INSERT INTO `team` (`id`) VALUES (1)")
        await connection.query("INSERT INTO `member` (`mail`, `nick`, `team`) VALUES ('a@example.com', 'ada', 1)")
        const columnsBefore = await columnSnapshot(connection, ["team", "member"])

        // team.id INT → BIGINT and member.team with it (key dropped / re-added); mail renamed email and longer
        // (collation and comment kept, unique index follows); nick NOT NULL with a default; status default changed
        const desired: TableDefinition[] = [
          { name: "team", columns: [pk] as Any, indexes: [], foreignKeys: [] },
          {
            name: "member",
            columns: [
              pk,
              { name: "email", type: "varchar", length: 255, nullable: false, unique: true },
              { name: "nick", type: "varchar", length: 50, nullable: true, default: "anon" },
              { name: "status", type: "varchar", length: 20, nullable: false, default: "active" },
              { name: "team", type: "bigint", nullable: true }
            ] as Any,
            indexes: [idx("idx_member_email", ["email"], true), idx("fk_member_team", ["team"], false)],
            foreignKeys: [{ ...fk("member", "team", "team"), onDelete: "SET NULL" }] as Any
          }
        ]
        const { diff, migration, content } = await generateMigration(connection, desired)
        assert.deepStrictEqual(diff.columnsToRename.map((r: Any) => `${r.from}>${r.to}`), ["mail>email"])
        await migration.up(connection)

        const [[row]] = (await connection.query("SELECT * FROM `member`")) as Any
        assert.strictEqual(row.email, "a@example.com", content)
        const [[full]] = (await connection.query(
          "SELECT COLLATION_NAME AS collation, COLUMN_COMMENT AS comment, CHARACTER_MAXIMUM_LENGTH AS length FROM information_schema.COLUMNS " +
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'member' AND COLUMN_NAME = 'email'"
        )) as Any
        assert.deepStrictEqual([full.collation, full.comment, Number(full.length)], ["utf8mb4_bin", "Login", 255])
        await rejectsDuplicate(connection.query("INSERT INTO `member` (`email`) VALUES ('a@example.com')")) // index followed
        await assert.rejects(connection.query("INSERT INTO `member` (`email`, `team`) VALUES ('b@example.com', 99)"), (e: Any) => e.code === "ER_NO_REFERENCED_ROW_2")

        const again = await generateMigration(connection, desired)
        assert.strictEqual(again.diff.isEmpty(), true, JSON.stringify(again.diff, null, 1))

        await migration.down(connection)
        assert.deepStrictEqual(await columnSnapshot(connection, ["team", "member"]), columnsBefore)
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("F27: a narrowing change with rows in the way is refused (strict mode); the summary's query finds them", async () => {
      const server = await mysql.createConnection(url)
      const database = `lyra_f27c_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)
      try {
        await connection.query("CREATE TABLE `note` (`id` BIGINT AUTO_INCREMENT NOT NULL, `title` VARCHAR(255) NULL, PRIMARY KEY (`id`))")
        await connection.query("INSERT INTO `note` (`title`) VALUES ('short'), (?), (NULL)", ["x".repeat(40)])
        const desired: TableDefinition[] = [
          { name: "note", columns: [pk, { name: "title", type: "varchar", length: 20, nullable: false }] as Any, indexes: [], foreignKeys: [] }
        ]
        const { diff, migration } = await generateMigration(connection, desired)
        assert.strictEqual(diff.isDestructive(), true)
        const issues = diff.columnsToModify[0].narrowing
        for (const issue of issues) {
          const [[result]] = (await connection.query(issue.query)) as Any
          assert.strictEqual(Number(Object.values(result)[0]), 1, issue.query) // one row each: too long, NULL
        }
        await assert.rejects(migration.up(connection))
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("F26: save() on assigned / uuid keys: upsert with FOUND_ROWS on and off, concurrent first saves, other unique keys", async () => {
      const server = await mysql.createConnection(url)
      const database = `lyra_f26_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const dbUrl = `${url.replace(/\/$/, "")}/${database}`
      const pools = [
        { label: "FOUND_ROWS on", pool: mysql.createPool({ uri: dbUrl, connectionLimit: 4 }) },
        { label: "FOUND_ROWS off", pool: mysql.createPool({ uri: dbUrl, connectionLimit: 4, flags: ["-FOUND_ROWS"] }) }
      ]
      const { Repository, Column, Table, db } = await loadOrm()
      const originalQuery = db.query
      try {
        await pools[0].pool.query(
          "CREATE TABLE `token` (`id` CHAR(36) NOT NULL, `label` VARCHAR(50) NOT NULL, `n` INT NULL, " +
            "PRIMARY KEY (`id`), UNIQUE INDEX `idx_token_label` (`label`))"
        )
        class Token {}
        Column({ type: "char", size: 36, pk: true, generated: "uuid" })(Token.prototype, "id")
        Column({ type: "varchar", size: 50, unique: true })(Token.prototype, "label")
        Column({ type: "int", nullable: true })(Token.prototype, "n")
        Table()(Token)
        const repo = new (class extends Repository<Any> {
          constructor() {
            super(Token)
          }
        })()
        const count = async (pool: Any, where = "1 = 1", params: unknown[] = []) => {
          const [[row]] = (await pool.query(`SELECT COUNT(*) AS c FROM \`token\` WHERE ${where}`, params)) as Any
          return Number(row.c)
        }

        for (const { label, pool } of pools) {
          db.query = (sql: string, params?: unknown[]) => pool.query(sql, params)
          await pool.query("DELETE FROM `token`")
          const id = randomUUID()

          assert.strictEqual((await repo.save({ id, label: "a", n: 1 })).n, 1, label)
          assert.strictEqual((await repo.save({ id, label: "a", n: 2 })).n, 2, label)
          const same = await repo.save({ id, label: "a", n: 2 }) // identical: 0 rows reported when FOUND_ROWS is off
          assert.strictEqual(same.n, 2, label)
          assert.strictEqual(await count(pool), 1, label)

          const fresh = randomUUID()
          await Promise.all([repo.save({ id: fresh, label: "b", n: 1 }), repo.save({ id: fresh, label: "b", n: 1 })])
          assert.strictEqual(await count(pool, "`id` = ?", [fresh]), 1, label)

          // Another unique key: the app's error, and the other row untouched
          await assert.rejects(repo.save({ id: randomUUID(), label: "a", n: 9 }), (e: Any) => e.code === "ER_DUP_ENTRY", label)
          const [[owner]] = (await pool.query("SELECT `id`, `n` FROM `token` WHERE `label` = 'a'")) as Any
          assert.deepStrictEqual([owner.id, owner.n], [id, 2], label)

          const generated = await repo.save({ label: "c" })
          assert.match(String(generated.id), /^[0-9a-f-]{36}$/, label)
        }
      } finally {
        db.query = originalQuery
        for (const { pool } of pools) await pool.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })

    it("fresh database: one unique index per unique column, and nothing left to do afterwards", async () => {
      const server = await mysql.createConnection(url)
      const database = `lyra_f12_${Math.random().toString(36).slice(2, 10)}`
      await server.query(`CREATE DATABASE \`${database}\``)
      const connection = await mysql.createConnection(`${url.replace(/\/$/, "")}/${database}`)

      try {
        const { migration } = await generateMigration(connection, desiredTables())
        await migration.up(connection)

        assert.deepStrictEqual(await uniqueIndexes(connection, "user"), ["idx_user_email(email)", "idx_user_profile(profile)"])
        assert.deepStrictEqual(await uniqueIndexes(connection, "passport"), ["idx_passport_owner(owner)"])

        const again = await generateMigration(connection, desiredTables())
        assert.deepStrictEqual(again.diff.indexesToAdd, [])
        assert.deepStrictEqual(again.diff.indexesToRemove, [])
        assert.deepStrictEqual(again.diff.tablesToCreate, [])
        assert.deepStrictEqual(again.diff.foreignKeysToAdd, [])
      } finally {
        await connection.end()
        await server.query(`DROP DATABASE \`${database}\``)
        await server.end()
      }
    })
  })
}

if (urls.length === 0) {
  describe("F12 on real servers", () => {
    it("skipped: set LYRA_TEST_DB_URLS to run the migrations on MySQL / MariaDB", { skip: true }, () => {})
  })
}
