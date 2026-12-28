import "reflect-metadata";
import { DatabaseSchema } from '../interfaces/DatabaseSchema.js';
/**
 * Index name: idx_<table>_<col1>_<col2>..., shortened with a stable hash past 64 characters
 */
export declare function indexName(tableName: string, columns: string[]): string;
export declare class EntitySchemaBuilder<T extends object> {
    /**
     * Build a DatabaseSchema from all entities in src/entity folder
     */
    buildSchemaFromEntities(): Promise<DatabaseSchema>;
    /**
     * Build a TableDefinition from an entity instance
     */
    private buildTableDefinition;
    /**
     * Indexes declared on @Table({ unique, indexes }), checked against the entity's columns
     * @throws {Error} - On an unknown column, an empty list, a column listed twice, the same columns or name twice
     * @private
     */
    private declaredIndexes;
    /**
     * Get all entity instances from the entity folder
     */
    private getEntities;
}
