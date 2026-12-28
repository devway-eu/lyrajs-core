import { DatabaseSchema } from '../interfaces/DatabaseSchema.js';
/**
 * SchemaIntrospector
 * Introspects the current database schema using information_schema
 * MySQL-specific implementation
 */
export declare class SchemaIntrospector {
    private connection;
    constructor(connection: any);
    /**
     * Get the complete current schema from the database
     */
    getCurrentSchema(): Promise<DatabaseSchema>;
    /**
     * Get all table names in the current database
     */
    private getTables;
    /**
     * Get all columns for a specific table
     */
    private getColumns;
    /**
     * Columns with a json_valid() check constraint (MariaDB's JSON columns). Servers without that information_schema
     * table (MySQL < 8.0.16) or without TABLE_NAME in it (MySQL) answer an error: no such columns, MySQL has a JSON type.
     */
    private getJsonCheckedColumns;
    /**
     * Get all indexes for a specific table
     */
    private getIndexes;
    /**
     * Get all foreign keys for a specific table
     */
    private getForeignKeys;
    /**
     * Check if migrations tracking tables exist
     */
    migrationTablesExist(): Promise<boolean>;
    /**
     * Initialize migration tracking tables
     */
    initializeMigrationTables(): Promise<void>;
}
