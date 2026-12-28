import * as fs from "node:fs";
import * as path from "node:path";
import * as process from "node:process";
import * as readline from "node:readline";
import { LyraConsole } from '../../../console/LyraConsole.js';
import { sqlDefinition, sqlType } from '../differ/columnDefinition.js';
import { EntitySchemaBuilder } from '../builder/EntitySchemaBuilder.js';
import { SchemaIntrospector } from '../introspector/SchemaIntrospector.js';
import { SchemaDiffer } from '../differ/SchemaDiffer.js';
/**
 * MigrationGenerator
 * Generates TypeScript migration files based on entity changes
 */
/**
 * Escapes SQL written inside the generated migration's template literals (`connection.query(`...`)`)
 */
const escapeForTemplate = (sql) => sql.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
/** Quoted identifier (raw SQL) */
const q = (name) => `\`${name}\``;
/** One `await connection.query(...)` line of a generated migration, from raw SQL */
const emitQuery = (rawSql) => `    await connection.query(\`${escapeForTemplate(rawSql)}\`)\n`;
/** ADD CONSTRAINT ... FOREIGN KEY, as raw SQL */
const rawAddForeignKey = (table, fk) => `ALTER TABLE ${q(table)} ADD CONSTRAINT ${q(fk.name)} FOREIGN KEY (${q(fk.column)}) ` +
    `REFERENCES ${q(fk.referencedTable)} (${q(fk.referencedColumn)}) ` +
    `ON UPDATE ${(fk.onUpdate || 'CASCADE').toUpperCase()} ON DELETE ${(fk.onDelete || 'RESTRICT').toUpperCase()}`;
export class MigrationGenerator {
    constructor(connection) {
        this.connection = connection;
        /** Column renames the developer rejected ("table.from>to"), set by the rename prompt */
        this.rejectedColumnRenames = [];
    }
    /**
     * Generate a new migration file
     */
    async generate(options = {}) {
        LyraConsole.info("\u2699 Analyzing schema changes..."); // ⚙ Gear symbol
        // 1. Build desired schema from entities
        const entityBuilder = new EntitySchemaBuilder();
        const desiredSchema = await entityBuilder.buildSchemaFromEntities();
        // 2. Get current schema from database
        const introspector = new SchemaIntrospector(this.connection);
        // Initialize migration tables if they don't exist
        const tablesExist = await introspector.migrationTablesExist();
        if (!tablesExist) {
            LyraConsole.info("\u2699 Initializing migration tracking tables..."); // ⚙ Gear symbol
            await introspector.initializeMigrationTables();
            LyraConsole.success("\u2713 Migration tables created successfully"); // ✓ Check mark
        }
        const currentSchema = await introspector.getCurrentSchema();
        this.serverVersion = await this.readServerVersion();
        // 3. Diff the schemas
        const differ = new SchemaDiffer();
        let diff = differ.diff(currentSchema, desiredSchema);
        // 4. Prompt user to confirm detected renames; rejected ones: diff again without them (drop + add, with the
        // indexes and keys of the real columns)
        await this.promptForRenameConfirmation(diff);
        if (this.rejectedColumnRenames.length > 0) {
            const confirmedTables = diff.tablesToRename;
            diff = differ.diff(currentSchema, desiredSchema, { rejectedColumnRenames: this.rejectedColumnRenames });
            diff.tablesToRename = confirmedTables;
        }
        // 5. Check if there are any changes
        if (diff.isEmpty()) {
            LyraConsole.success("\u2713 No schema changes detected - entities match database"); // ✓ Check mark
            return;
        }
        // 6. Generate migration class
        const timestamp = Date.now();
        const className = `Migration_${timestamp}`;
        const migrationContent = this.buildMigrationClass(className, timestamp, diff);
        // 6. Write migration file
        const migrationDir = path.join(process.cwd(), 'migrations');
        if (!fs.existsSync(migrationDir)) {
            fs.mkdirSync(migrationDir, { recursive: true });
        }
        const filename = `${className}.ts`;
        const filepath = path.join(migrationDir, filename);
        fs.writeFileSync(filepath, migrationContent);
        // 7. Show summary
        LyraConsole.success(`\u2713 Migration created: ${filename}`); // ✓ Check mark
        this.printDiffSummary(diff);
    }
    /**
     * Prompt user to confirm detected renames
     * Returns the confirmed renames and updates diff to remove false positives
     */
    async promptForRenameConfirmation(diff) {
        const CYAN = '\x1b[36m';
        const YELLOW = '\x1b[33m';
        const GREEN = '\x1b[32m';
        const RESET = '\x1b[0m';
        const BOLD = '\x1b[1m';
        // Check if there are any detected renames
        if (diff.columnsToRename.length === 0 && diff.tablesToRename.length === 0) {
            return;
        }
        console.log(`\n${CYAN}${BOLD}🔍 Potential Renames Detected${RESET}`);
        console.log(`${YELLOW}Review the following potential renames and confirm whether they are actual renames or separate drop/create operations.${RESET}\n`);
        const confirmedColumnRenames = [];
        const confirmedTableRenames = [];
        // Prompt for column renames
        for (const rename of diff.columnsToRename) {
            const confidencePercent = Math.round(rename.confidence * 100);
            const confidenceTag = rename.confidence >= 0.8 ? `${GREEN}HIGH` : `${YELLOW}MEDIUM`;
            console.log(`${CYAN}Column Rename Detected:${RESET}`);
            console.log(`  Table: ${rename.table}`);
            console.log(`  From: ${rename.from} → To: ${rename.to}`);
            console.log(`  Confidence: ${confidenceTag} (${confidencePercent}%)${RESET}`);
            const isRename = await this.askYesNo(`  Is this a rename? (y/n): `);
            if (isRename) {
                confirmedColumnRenames.push(rename);
                console.log(`  ${GREEN}✓ Confirmed as rename${RESET}\n`);
            }
            else {
                console.log(`  ${YELLOW}✗ Treating as drop + create${RESET}\n`);
            }
        }
        // Prompt for table renames
        for (const rename of diff.tablesToRename) {
            console.log(`${CYAN}Table Rename Detected:${RESET}`);
            console.log(`  From: ${rename.from} → To: ${rename.to}`);
            const isRename = await this.askYesNo(`  Is this a rename? (y/n): `);
            if (isRename) {
                confirmedTableRenames.push(rename);
                console.log(`  ${GREEN}✓ Confirmed as rename${RESET}\n`);
            }
            else {
                console.log(`  ${YELLOW}✗ Treating as drop + create${RESET}\n`);
            }
        }
        // Rejected column renames are a drop + add (never guessed: they differ in data). generate() diffs again without
        // them, so indexes and keys are compared on the real columns.
        const rejectedColumnRenames = diff.columnsToRename.filter(r => !confirmedColumnRenames.includes(r));
        diff.columnsToRename = confirmedColumnRenames;
        for (const rejected of rejectedColumnRenames) {
            diff.columnsToRemove.push({ table: rejected.table, column: rejected.from });
            if (rejected.toDefinition)
                diff.columnsToAdd.push({ table: rejected.table, column: rejected.toDefinition });
        }
        this.rejectedColumnRenames = rejectedColumnRenames.map(r => `${r.table}.${r.from}>${r.to}`);
        diff.tablesToRename = confirmedTableRenames;
    }
    /**
     * Helper to ask yes/no questions
     */
    async readServerVersion() {
        var _a;
        try {
            const result = await this.connection.query("SELECT VERSION() AS version");
            const rows = Array.isArray(result === null || result === void 0 ? void 0 : result[0]) ? result[0] : result;
            return ((_a = rows === null || rows === void 0 ? void 0 : rows[0]) === null || _a === void 0 ? void 0 : _a.version) ? String(rows[0].version) : undefined;
        }
        catch (_b) {
            return undefined;
        }
    }
    async askYesNo(question) {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
        return new Promise(resolve => {
            rl.question(question, answer => {
                rl.close();
                const normalized = answer.trim().toLowerCase();
                resolve(normalized === "y" || normalized === "yes");
            });
        });
    }
    /**
     * Build the TypeScript migration class content using string concatenation
     */
    buildMigrationClass(className, timestamp, diff) {
        let content = ``;
        // Import statement
        content += `import { MigrationInterface } from "@lyra-js/core"\n\n`;
        // Class documentation
        content += `/**\n`;
        content += ` * Generated migration: ${className}\n`;
        content += ` * Generated at: ${new Date(timestamp).toISOString()}\n`;
        content += ` */\n`;
        // Class declaration
        content += `export class ${className} implements MigrationInterface {\n`;
        content += `  readonly version = "${timestamp}"\n`;
        content += `  readonly isDestructive = ${diff.isDestructive()}\n`;
        content += `  readonly canRunInParallel = true\n\n`;
        // up() method
        content += `  async up(connection: any): Promise<void> {\n`;
        content += this.generateUpSQL(diff);
        content += `  }\n\n`;
        // down() method
        content += `  async down(connection: any): Promise<void> {\n`;
        content += this.generateDownSQL(diff);
        content += `  }\n\n`;
        // dryRun() method
        content += `  async dryRun(connection: any): Promise<string[]> {\n`;
        content += `    return [\n`;
        content += this.generateDryRunSQL(diff);
        content += `    ]\n`;
        content += `  }\n`;
        content += `}\n`;
        return content;
    }
    /**
     * Generate UP migration SQL
     */
    generateUpSQL(diff) {
        var _a;
        let sql = ``;
        // 1. Rename tables (must happen first to preserve data)
        for (const tableRename of diff.tablesToRename) {
            sql += `    await connection.query(\`RENAME TABLE \\\`${tableRename.from}\\\` TO \\\`${tableRename.to}\\\`\`)\n`;
        }
        // 2. Column renames: CHANGE COLUMN in step 7, with the column changes
        // 3. Drop foreign keys that will be removed
        for (const fkRemove of diff.foreignKeysToRemove) {
            sql += `    await connection.query(\`ALTER TABLE \\\`${fkRemove.table}\\\` DROP FOREIGN KEY \\\`${fkRemove.foreignKey}\\\`\`)\n`;
        }
        // 4. Create new tables
        for (const table of diff.tablesToCreate) {
            const createSQL = this.generateCreateTableSQL(table);
            sql += `    await connection.query(\`${createSQL}\`)\n`;
        }
        // 5. Drop tables
        for (const tableName of diff.tablesToDrop) {
            sql += `    await connection.query(\`DROP TABLE IF EXISTS \\\`${tableName}\\\`\`)\n`;
        }
        // 6. Add columns
        for (const colAdd of diff.columnsToAdd) {
            const addSQL = this.generateAddColumnSQL(colAdd.table, colAdd.column);
            sql += `    await connection.query(\`${addSQL}\`)\n`;
        }
        // 7. Column changes (F27): foreign keys on the changed columns dropped, CHANGE COLUMN for confirmed renames and
        // MODIFY COLUMN with the full definition, then the keys added back
        const keysAround = (_a = diff.foreignKeysAroundColumnChanges) !== null && _a !== void 0 ? _a : [];
        for (const key of keysAround) {
            sql += emitQuery(`ALTER TABLE ${q(key.table)} DROP FOREIGN KEY ${q(key.before.name)}`);
        }
        for (const statement of this.columnChangeStatements(diff, 'up'))
            sql += emitQuery(statement);
        for (const key of keysAround)
            sql += emitQuery(rawAddForeignKey(key.table, key.after));
        // 7b. Remove indexes (duplicates, undeclared). Before removing columns: dropping a column drops its indexes.
        // Replaced indexes are handled with their replacement in step 9.
        for (const idxRemove of diff.indexesToRemove) {
            if (idxRemove.reason === 'replaced')
                continue;
            sql += `    await connection.query(\`${this.generateDropIndexSQL(idxRemove.table, idxRemove.index)}\`)\n`;
        }
        // 8. Remove columns
        for (const colRemove of diff.columnsToRemove) {
            sql += `    await connection.query(\`ALTER TABLE \\\`${colRemove.table}\\\` DROP COLUMN \\\`${colRemove.column}\\\`\`)\n`;
        }
        // 9. Add indexes (an index replacing one of the same name: DROP + ADD in a single ALTER TABLE, so a foreign
        // key relying on it is never left without an index)
        for (const idxAdd of diff.indexesToAdd) {
            const idxSQL = idxAdd.replaces
                ? this.generateReplaceIndexSQL(idxAdd.table, idxAdd.replaces.name, idxAdd.index)
                : this.generateAddIndexSQL(idxAdd.table, idxAdd.index);
            sql += `    await connection.query(\`${idxSQL}\`)\n`;
        }
        // 9b. Add indexes for newly created tables
        for (const table of diff.tablesToCreate) {
            for (const index of table.indexes) {
                const idxSQL = this.generateAddIndexSQL(table.name, index);
                sql += `    await connection.query(\`${idxSQL}\`)\n`;
            }
        }
        // 11. Add foreign keys
        for (const fkAdd of diff.foreignKeysToAdd) {
            const fkSQL = this.generateAddForeignKeySQL(fkAdd.table, fkAdd.foreignKey);
            sql += `    await connection.query(\`${fkSQL}\`)\n`;
        }
        // 11b. Add foreign keys for newly created tables
        for (const table of diff.tablesToCreate) {
            for (const fk of table.foreignKeys) {
                const fkSQL = this.generateAddForeignKeySQL(table.name, fk);
                sql += `    await connection.query(\`${fkSQL}\`)\n`;
            }
        }
        if (sql === ``) {
            sql = `    // No changes\n`;
        }
        return sql;
    }
    /**
     * Generate DOWN migration SQL (reverse operations)
     */
    generateDownSQL(diff) {
        var _a;
        let sql = ``;
        // Reverse order: remove FKs, remove indexes, restore columns, restore tables, reverse renames
        // 0. Column changes back to the previous definitions (keys on them dropped and added back with their old columns)
        const keysAround = (_a = diff.foreignKeysAroundColumnChanges) !== null && _a !== void 0 ? _a : [];
        for (const key of keysAround) {
            sql += emitQuery(`ALTER TABLE ${q(key.table)} DROP FOREIGN KEY ${q(key.after.name)}`);
        }
        for (const statement of this.columnChangeStatements(diff, 'down'))
            sql += emitQuery(statement);
        for (const key of keysAround)
            sql += emitQuery(rawAddForeignKey(key.table, key.before));
        // 1. Drop foreign keys that were added
        for (const fkAdd of diff.foreignKeysToAdd) {
            sql += `    await connection.query(\`ALTER TABLE \\\`${fkAdd.table}\\\` DROP FOREIGN KEY \\\`${fkAdd.foreignKey.name}\\\`\`)\n`;
        }
        // 2. Drop indexes that were added (a replacement gets the previous definition back, in one statement)
        for (const idxAdd of diff.indexesToAdd) {
            const idxSQL = idxAdd.replaces
                ? this.generateReplaceIndexSQL(idxAdd.table, idxAdd.index.name, idxAdd.replaces)
                : this.generateDropIndexSQL(idxAdd.table, idxAdd.index.name);
            sql += `    await connection.query(\`${idxSQL}\`)\n`;
        }
        // 2b. Restore indexes that were removed (not those on columns this migration removes: not restored either)
        for (const idxRemove of diff.indexesToRemove) {
            if (idxRemove.reason === 'replaced' || !idxRemove.definition)
                continue;
            const removedColumns = new Set(diff.columnsToRemove.filter(c => c.table === idxRemove.table).map(c => c.column.toLowerCase()));
            if (idxRemove.definition.columns.some(c => removedColumns.has(String(c).toLowerCase())))
                continue;
            sql += `    await connection.query(\`${this.generateAddIndexSQL(idxRemove.table, idxRemove.definition)}\`)\n`;
        }
        // 3. Drop columns that were added
        for (const colAdd of diff.columnsToAdd) {
            sql += `    await connection.query(\`ALTER TABLE \\\`${colAdd.table}\\\` DROP COLUMN \\\`${colAdd.column.name}\\\`\`)\n`;
        }
        // 4. Column renames are reversed with the column changes (step 0)
        // 5. Restore tables that were dropped
        for (const tableName of diff.tablesToDrop) {
            sql += `    // TODO: Restore table ${tableName} - requires backup\n`;
        }
        // 5b. Drop foreign keys for tables that will be dropped
        for (const table of diff.tablesToCreate) {
            for (const fk of table.foreignKeys) {
                sql += `    await connection.query(\`ALTER TABLE \\\`${table.name}\\\` DROP FOREIGN KEY \\\`${fk.name}\\\`\`)\n`;
            }
        }
        // 6. Drop tables that were created
        for (const table of diff.tablesToCreate) {
            sql += `    await connection.query(\`DROP TABLE IF EXISTS \\\`${table.name}\\\`\`)\n`;
        }
        // 7. Reverse table renames
        for (const tableRename of diff.tablesToRename) {
            sql += `    await connection.query(\`RENAME TABLE \\\`${tableRename.to}\\\` TO \\\`${tableRename.from}\\\`\`)\n`;
        }
        if (sql === ``) {
            sql = `    // No changes\n`;
        }
        return sql;
    }
    /**
     * Generate dry run SQL preview
     */
    generateDryRunSQL(diff) {
        let sql = ``;
        for (const table of diff.tablesToCreate) {
            const createSQL = this.generateCreateTableSQL(table).replace(/"/g, '\\"');
            sql += `      "${createSQL}",\n`;
        }
        for (const colAdd of diff.columnsToAdd) {
            const addSQL = this.generateAddColumnSQL(colAdd.table, colAdd.column).replace(/"/g, '\\"');
            sql += `      "${addSQL}",\n`;
        }
        for (const statement of this.columnChangeStatements(diff, 'up')) {
            sql += `      "${escapeForTemplate(statement).replace(/"/g, '\\"')}",\n`;
        }
        for (const idxRemove of diff.indexesToRemove) {
            if (idxRemove.reason === 'replaced')
                continue;
            const idxSQL = this.generateDropIndexSQL(idxRemove.table, idxRemove.index).replace(/"/g, '\\"');
            sql += `      "${idxSQL}",\n`;
        }
        for (const idxAdd of diff.indexesToAdd) {
            const idxSQL = (idxAdd.replaces
                ? this.generateReplaceIndexSQL(idxAdd.table, idxAdd.replaces.name, idxAdd.index)
                : this.generateAddIndexSQL(idxAdd.table, idxAdd.index)).replace(/"/g, '\\"');
            sql += `      "${idxSQL}",\n`;
        }
        for (const table of diff.tablesToCreate) {
            for (const index of table.indexes) {
                const idxSQL = this.generateAddIndexSQL(table.name, index).replace(/"/g, '\\"');
                sql += `      "${idxSQL}",\n`;
            }
        }
        for (const fkAdd of diff.foreignKeysToAdd) {
            const fkSQL = this.generateAddForeignKeySQL(fkAdd.table, fkAdd.foreignKey).replace(/"/g, '\\"');
            sql += `      "${fkSQL}",\n`;
        }
        for (const table of diff.tablesToCreate) {
            for (const fk of table.foreignKeys) {
                const fkSQL = this.generateAddForeignKeySQL(table.name, fk).replace(/"/g, '\\"');
                sql += `      "${fkSQL}",\n`;
            }
        }
        // Remove trailing comma and newline
        if (sql.endsWith(',\n')) {
            sql = sql.slice(0, -2) + '\n';
        }
        return sql;
    }
    /**
     * Generate CREATE TABLE SQL
     */
    generateCreateTableSQL(table) {
        let sql = `CREATE TABLE IF NOT EXISTS \\\`${table.name}\\\` (`;
        const columnDefs = [];
        // Add columns: full definitions (explicit NULL / NOT NULL: MariaDB < 10.10 turns a TIMESTAMP without it into
        // NOT NULL with an automatic default). No inline UNIQUE: unique indexes come from table.indexes (F12).
        for (const col of table.columns) {
            const definition = sqlDefinition(col, undefined, { table: table.name, serverVersion: this.serverVersion });
            columnDefs.push(`\\\`${col.name}\\\` ${escapeForTemplate(definition)}`);
        }
        sql += columnDefs.join(', ');
        // Add primary key
        const pk = table.columns.find(c => c.primary);
        if (pk) {
            sql += `, PRIMARY KEY (\\\`${pk.name}\\\`)`;
        }
        sql += ')';
        return sql;
    }
    /**
     * Generate ADD COLUMN SQL
     */
    generateAddColumnSQL(tableName, column) {
        const definition = sqlDefinition(column, undefined, { table: tableName, serverVersion: this.serverVersion });
        return `ALTER TABLE \\\`${tableName}\\\` ADD COLUMN \\\`${column.name}\\\` ${escapeForTemplate(definition)}`;
    }
    /**
     * Generate MODIFY COLUMN SQL
     */
    generateModifyColumnSQL(tableName, columnName, newType) {
        return `ALTER TABLE \\\`${tableName}\\\` MODIFY COLUMN \\\`${columnName}\\\` ${newType}`;
    }
    /**
     * Generate DROP INDEX SQL
     */
    generateDropIndexSQL(tableName, indexName) {
        return `ALTER TABLE \\\`${tableName}\\\` DROP INDEX \\\`${indexName}\\\``;
    }
    /**
     * Generate the SQL replacing an index by another of the same name, in one ALTER TABLE
     * (MySQL 8 and MariaDB apply both clauses together, so a foreign key needing the index stays covered)
     */
    generateReplaceIndexSQL(tableName, droppedName, index) {
        return this.generateAddIndexSQL(tableName, index)
            .replace(` ADD `, ` DROP INDEX \\\`${droppedName}\\\`, ADD `);
    }
    /**
     * Column change statements, as raw SQL (escaped when written): CHANGE COLUMN for confirmed renames, MODIFY COLUMN for
     * changed columns, each with the full definition (UNSIGNED, charset, collation, ON UPDATE, comment kept from the
     * database). 'down' restores the previous definitions and names.
     */
    columnChangeStatements(diff, direction) {
        const context = (table) => ({ table, serverVersion: this.serverVersion });
        const renames = diff.columnsToRename.filter(r => r.fromDefinition && r.toDefinition);
        const modified = new Map();
        for (const change of diff.columnsToModify) {
            const key = `${change.table}.${change.column}`;
            if (!modified.has(key) && change.fromDefinition && change.toDefinition)
                modified.set(key, change);
        }
        const statements = [];
        if (direction === 'up') {
            for (const r of renames) {
                const definition = sqlDefinition(r.toDefinition, r.fromDefinition, context(r.table));
                statements.push(`ALTER TABLE ${q(r.table)} CHANGE COLUMN ${q(r.from)} ${q(r.to)} ${definition}`);
            }
            for (const c of modified.values()) {
                const definition = sqlDefinition(c.toDefinition, c.fromDefinition, context(c.table));
                statements.push(`ALTER TABLE ${q(c.table)} MODIFY COLUMN ${q(c.column)} ${definition}`);
            }
        }
        else {
            for (const c of modified.values()) {
                const definition = sqlDefinition(c.fromDefinition, c.fromDefinition, context(c.table));
                statements.push(`ALTER TABLE ${q(c.table)} MODIFY COLUMN ${q(c.column)} ${definition}`);
            }
            for (const r of renames) {
                const definition = sqlDefinition(r.fromDefinition, r.fromDefinition, context(r.table));
                statements.push(`ALTER TABLE ${q(r.table)} CHANGE COLUMN ${q(r.to)} ${q(r.from)} ${definition}`);
            }
        }
        return statements;
    }
    /**
     * Generate ADD INDEX SQL
     */
    generateAddIndexSQL(tableName, index) {
        const unique = index.unique ? 'UNIQUE ' : '';
        const columns = index.columns.map(c => `\\\`${c}\\\``).join(', ');
        return `ALTER TABLE \\\`${tableName}\\\` ADD ${unique}INDEX \\\`${index.name}\\\` (${columns})`;
    }
    /**
     * Generate ADD FOREIGN KEY SQL
     */
    generateAddForeignKeySQL(tableName, fk) {
        const onUpdate = fk.onUpdate ? fk.onUpdate.toUpperCase() : 'CASCADE';
        const onDelete = fk.onDelete ? fk.onDelete.toUpperCase() : 'RESTRICT';
        let sql = `ALTER TABLE \\\`${tableName}\\\` ADD CONSTRAINT \\\`${fk.name}\\\` `;
        sql += `FOREIGN KEY (\\\`${fk.column}\\\`) `;
        sql += `REFERENCES \\\`${fk.referencedTable}\\\` (\\\`${fk.referencedColumn}\\\`)`;
        sql += ` ON UPDATE ${onUpdate}`;
        sql += ` ON DELETE ${onDelete}`;
        return sql;
    }
    /**
     * Generate RENAME COLUMN SQL
     * Note: MySQL uses CHANGE COLUMN which requires the full column definition
     * For simplicity, we'll use a comment noting this needs the column type
     */
    generateRenameColumnSQL(rename) {
        // Note: In a real implementation, you'd need to fetch the column definition
        // For now, we'll use a TODO comment
        return `// TODO: Rename column \\\`${rename.table}\\\`.\\\`${rename.from}\\\` to \\\`${rename.to}\\\` - requires full column definition`;
    }
    /**
     * Print a summary of the diff
     */
    printDiffSummary(diff) {
        var _a, _b;
        const GREEN = '\x1b[32m';
        const YELLOW = '\x1b[33m';
        const CYAN = '\x1b[36m';
        const RED = '\x1b[31m';
        const RESET = '\x1b[0m';
        console.log(`${CYAN}📊 Changes Summary:${RESET}`);
        if (diff.tablesToCreate.length > 0) {
            console.log(`  ${GREEN}✓ Tables to create: ${diff.tablesToCreate.length}${RESET}`);
            diff.tablesToCreate.forEach(t => console.log(`    ${GREEN}- ${t.name}${RESET}`));
        }
        if (diff.tablesToDrop.length > 0) {
            console.log(`  ${RED}⚠️  Tables to drop: ${diff.tablesToDrop.length}${RESET}`);
            diff.tablesToDrop.forEach(t => console.log(`    ${RED}- ${t}${RESET}`));
        }
        if (diff.tablesToRename.length > 0) {
            console.log(`  ${CYAN}✓ Tables to rename: ${diff.tablesToRename.length}${RESET}`);
            diff.tablesToRename.forEach(r => console.log(`    ${CYAN}- ${r.from} → ${r.to}${RESET}`));
        }
        if (diff.columnsToAdd.length > 0) {
            console.log(`  ${GREEN}✓ Columns to add: ${diff.columnsToAdd.length}${RESET}`);
        }
        if (diff.columnsToRemove.length > 0) {
            console.log(`  ${YELLOW}⚠️  Columns to remove: ${diff.columnsToRemove.length}${RESET}`);
        }
        const changedColumns = new Map();
        for (const change of diff.columnsToModify) {
            const key = `${change.table}.${change.column}`;
            changedColumns.set(key, [...((_a = changedColumns.get(key)) !== null && _a !== void 0 ? _a : []), change]);
        }
        if (changedColumns.size > 0) {
            console.log(`  ${CYAN}✓ Columns to modify: ${changedColumns.size}${RESET}`);
            changedColumns.forEach((changes, key) => {
                const what = changes.map(c => c.changeType.replace('_CHANGE', '').toLowerCase().replace('_', '-')).join(', ');
                const first = changes[0];
                const types = first.fromDefinition && first.toDefinition ? ` (${sqlType(first.fromDefinition)} → ${sqlType(first.toDefinition)})` : '';
                console.log(`    ${CYAN}- ${key}: ${what}${types}${RESET}`);
            });
        }
        if (changedColumns.size > 0 || diff.columnsToRename.length > 0) {
            console.log(`  ${YELLOW}ℹ MODIFY / CHANGE COLUMN can rebuild the table and lock writes while it runs: on large tables, run it off-peak or with an online schema change tool${RESET}`);
        }
        const narrowing = [...changedColumns.entries()].filter(([, changes]) => { var _a; return ((_a = changes[0].narrowing) !== null && _a !== void 0 ? _a : []).length > 0; });
        if (narrowing.length > 0) {
            console.log(`  ${RED}⚠️  Narrowing column changes (destructive): ${narrowing.length}. In strict mode (the default), MySQL refuses the migration instead of losing data: fix the rows first.${RESET}`);
            for (const [key, changes] of narrowing) {
                for (const issue of (_b = changes[0].narrowing) !== null && _b !== void 0 ? _b : []) {
                    const rows = issue.query ? `rows in the way: ${issue.query}` : `this conversion can't be checked by one query: check the values first`;
                    console.log(`    ${RED}- ${key}: ${issue.reason}; ${rows}${RESET}`);
                }
            }
        }
        if (diff.columnsToRename.length > 0) {
            console.log(`  ${CYAN}✓ Columns to rename: ${diff.columnsToRename.length}${RESET}`);
            diff.columnsToRename.forEach(r => console.log(`    ${CYAN}- ${r.table}.${r.from} → ${r.to}${RESET}`));
        }
        const newIndexes = diff.indexesToAdd.filter(i => !i.replaces);
        if (newIndexes.length > 0) {
            console.log(`  ${GREEN}✓ Indexes to add: ${newIndexes.length}${RESET}`);
        }
        // A unique index added to an existing table fails on duplicate rows: the query that lists them
        const uniqueAdds = diff.indexesToAdd.filter(i => i.index.unique);
        if (uniqueAdds.length > 0) {
            console.log(`  ${YELLOW}⚠️  Unique indexes added to existing tables: rows already duplicated make the migration fail. Find them with:${RESET}`);
            uniqueAdds.forEach(i => {
                const cols = i.index.columns.map(c => `\`${c}\``);
                const notNull = cols.map(c => `${c} IS NOT NULL`).join(' AND ');
                console.log(`    ${YELLOW}- ${i.table}.${i.index.name}: SELECT ${cols.join(', ')}, COUNT(*) AS \`rows\` FROM \`${i.table}\` WHERE ${notNull} GROUP BY ${cols.join(', ')} HAVING COUNT(*) > 1${RESET}`);
            });
        }
        const replacedIndexes = diff.indexesToAdd.filter(i => i.replaces);
        if (replacedIndexes.length > 0) {
            console.log(`  ${CYAN}✓ Indexes to replace (same name, new definition): ${replacedIndexes.length}${RESET}`);
            replacedIndexes.forEach(i => console.log(`    ${CYAN}- ${i.table}.${i.index.name} (${i.index.columns.join(', ')})${RESET}`));
        }
        const duplicates = diff.indexesToRemove.filter(i => i.reason === 'duplicate');
        if (duplicates.length > 0) {
            const plural = duplicates.length > 1 ? 'indexes' : 'index';
            const word = duplicates.every(i => { var _a; return (_a = i.definition) === null || _a === void 0 ? void 0 : _a.unique; }) ? `unique ${plural}` : plural;
            console.log(`  ${GREEN}✓ ${duplicates.length} duplicate ${word} removed (an identical declared index stays)${RESET}`);
            duplicates.forEach(i => console.log(`    ${GREEN}- ${i.table}.${i.index}${RESET}`));
        }
        const uniquenessLost = diff.indexesToRemove.filter(i => i.losesUniqueness);
        if (uniquenessLost.length > 0) {
            console.log(`  ${RED}⚠️  Unique indexes dropped (uniqueness lost): ${uniquenessLost.length}${RESET}`);
            uniquenessLost.forEach(i => { var _a, _b; return console.log(`    ${RED}- ${i.table}.${i.index} (${(_b = (_a = i.definition) === null || _a === void 0 ? void 0 : _a.columns.join(', ')) !== null && _b !== void 0 ? _b : '?'})${RESET}`); });
        }
        const otherRemovals = diff.indexesToRemove.filter(i => i.reason !== 'duplicate' && i.reason !== 'replaced' && !i.losesUniqueness);
        if (otherRemovals.length > 0) {
            console.log(`  ${YELLOW}⚠️  Indexes to remove: ${otherRemovals.length}${RESET}`);
            otherRemovals.forEach(i => console.log(`    ${YELLOW}- ${i.table}.${i.index}${RESET}`));
        }
        const newTableFkCount = diff.tablesToCreate.reduce((sum, t) => sum + t.foreignKeys.length, 0);
        const totalFkCount = diff.foreignKeysToAdd.length + newTableFkCount;
        if (totalFkCount > 0) {
            console.log(`  ${GREEN}✓ Foreign keys to add: ${totalFkCount}${RESET}`);
            diff.foreignKeysToAdd.forEach(fk => console.log(`    ${GREEN}- ${fk.table}.${fk.foreignKey.column} → ${fk.foreignKey.referencedTable}.${fk.foreignKey.referencedColumn}${RESET}`));
            diff.tablesToCreate.forEach(t => t.foreignKeys.forEach(fk => console.log(`    ${GREEN}- ${t.name}.${fk.column} → ${fk.referencedTable}.${fk.referencedColumn}${RESET}`)));
        }
        console.log('');
    }
}
//# sourceMappingURL=MigrationGenerator.js.map