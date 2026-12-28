import "reflect-metadata";
import { ColumnType } from "../../orm/index.js";
/**
 * An index declared on @Table: a column list, or a name and columns
 * Default name: idx_<table>_<col1>_<col2> (shortened with a hash past MySQL's 64 characters)
 */
export type TableIndexDeclaration = string[] | {
    name?: string;
    columns: string[];
};
export type TableOptions = {
    /** Composite unique indexes (a single column can use @Column({ unique: true })) */
    unique?: TableIndexDeclaration[];
    /** Composite (non-unique) indexes */
    indexes?: TableIndexDeclaration[];
};
/**
 * Marks a class as an entity (table named after the class, lowercased)
 * @param {TableOptions} [options] - Composite indexes, built into migrations
 * @example
 * @Table({ unique: [["requester", "addressee"]] })
 * export class Contact extends Entity<Contact> { ... }
 */
export declare function Table(options?: TableOptions): (target: {
    name: string;
}) => void;
export declare function Column(config: ColumnType): (target: object, propertyKey: string) => void;
/**
 * Relation decorator for non-persisted relation properties
 * Defines relationship metadata for use with with() and withAll() methods
 * @param config - Relation configuration
 * @example
 * // ManyToMany
 * @Relation({ type: "manyToMany", entity: "Tag", through: "PostTag", foreignKey: "post", targetKey: "tag" })
 * tags: Tag[] = []
 *
 * // ManyToOne
 * @Relation({ type: "manyToOne", entity: "Category", foreignKey: "category_id" })
 * category: Category | null = null
 *
 * // OneToMany
 * @Relation({ type: "oneToMany", entity: "Post", foreignKey: "category_id" })
 * posts: Post[] = []
 */
export declare function Relation(config: {
    type: "oneToOne" | "oneToMany" | "manyToOne" | "manyToMany";
    entity: string;
    foreignKey?: string;
    through?: string;
    targetKey?: string;
}): (target: object, propertyKey: string) => void;
