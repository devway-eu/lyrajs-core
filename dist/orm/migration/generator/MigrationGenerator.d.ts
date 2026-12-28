import { GenerateOptions } from '../interfaces/types.js';
export declare class MigrationGenerator {
    private connection;
    /** Server version (SELECT VERSION()), read by generate(): some defaults need a recent server */
    serverVersion?: string;
    /** Column renames the developer rejected ("table.from>to"), set by the rename prompt */
    private rejectedColumnRenames;
    constructor(connection: any);
    /**
     * Generate a new migration file
     */
    generate(options?: GenerateOptions): Promise<void>;
    /**
     * Prompt user to confirm detected renames
     * Returns the confirmed renames and updates diff to remove false positives
     */
    private promptForRenameConfirmation;
    /**
     * Helper to ask yes/no questions
     */
    private readServerVersion;
    private askYesNo;
    /**
     * Build the TypeScript migration class content using string concatenation
     */
    private buildMigrationClass;
    /**
     * Generate UP migration SQL
     */
    private generateUpSQL;
    /**
     * Generate DOWN migration SQL (reverse operations)
     */
    private generateDownSQL;
    /**
     * Generate dry run SQL preview
     */
    private generateDryRunSQL;
    /**
     * Generate CREATE TABLE SQL
     */
    private generateCreateTableSQL;
    /**
     * Generate ADD COLUMN SQL
     */
    private generateAddColumnSQL;
    /**
     * Generate MODIFY COLUMN SQL
     */
    private generateModifyColumnSQL;
    /**
     * Generate DROP INDEX SQL
     */
    private generateDropIndexSQL;
    /**
     * Generate the SQL replacing an index by another of the same name, in one ALTER TABLE
     * (MySQL 8 and MariaDB apply both clauses together, so a foreign key needing the index stays covered)
     */
    private generateReplaceIndexSQL;
    /**
     * Column change statements, as raw SQL (escaped when written): CHANGE COLUMN for confirmed renames, MODIFY COLUMN for
     * changed columns, each with the full definition (UNSIGNED, charset, collation, ON UPDATE, comment kept from the
     * database). 'down' restores the previous definitions and names.
     */
    private columnChangeStatements;
    /**
     * Generate ADD INDEX SQL
     */
    private generateAddIndexSQL;
    /**
     * Generate ADD FOREIGN KEY SQL
     */
    private generateAddForeignKeySQL;
    /**
     * Generate RENAME COLUMN SQL
     * Note: MySQL uses CHANGE COLUMN which requires the full column definition
     * For simplicity, we'll use a comment noting this needs the column type
     */
    private generateRenameColumnSQL;
    /**
     * Print a summary of the diff
     */
    private printDiffSummary;
}
