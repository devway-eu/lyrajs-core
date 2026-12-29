import "reflect-metadata"

import { ColumnType } from "@/core/orm"
import { registerJsonColumnEntity } from "@/core/orm/jsonColumns"

/**
 * An index declared on @Table: a column list, or a name and columns
 * Default name: idx_<table>_<col1>_<col2> (shortened with a hash past MySQL's 64 characters)
 */
export type TableIndexDeclaration = string[] | { name?: string; columns: string[] }

export type TableOptions = {
  /** Composite unique indexes (a single column can use @Column({ unique: true })) */
  unique?: TableIndexDeclaration[]
  /** Composite (non-unique) indexes */
  indexes?: TableIndexDeclaration[]
}

/**
 * Marks a class as an entity (table named after the class, lowercased)
 * @param {TableOptions} [options] - Composite indexes, built into migrations
 * @example
 * @Table({ unique: [["requester", "addressee"]] })
 * export class Contact extends Entity<Contact> { ... }
 */
export function Table(options: TableOptions = {}) {
  return (target: { name: string }) => {
    const tableName = Reflect.getMetadata("entity:table", target) || target.name.toLowerCase()
    Reflect.defineMetadata("entity:table", tableName, target)
    const declared = [
      ...(options?.unique ?? []).map((declaration) => ({ declaration, unique: true })),
      ...(options?.indexes ?? []).map((declaration) => ({ declaration, unique: false }))
    ]
    Reflect.defineMetadata("entity:indexes", declared, target)
  }
}

export function Column(config: ColumnType) {
  return (target: object, propertyKey: string) => {
    const columns = Reflect.getMetadata("entity:columns", target) ?? []
    columns.push({ name: propertyKey, ...config })
    Reflect.defineMetadata("entity:columns", columns, target)
    // Raw query rows decode JSON columns from this registry (MariaDB sends them as text)
    if (String(config?.type).toLowerCase() === "json") {
      registerJsonColumnEntity((target as { constructor: abstract new (...args: never[]) => unknown }).constructor)
    }
  }
}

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
export function Relation(config: {
  type: "oneToOne" | "oneToMany" | "manyToOne" | "manyToMany"
  entity: string
  foreignKey?: string
  // ManyToMany specific
  through?: string
  targetKey?: string
}) {
  return (target: object, propertyKey: string) => {
    const relations = Reflect.getMetadata("entity:relations", target) ?? {}
    relations[propertyKey] = config
    Reflect.defineMetadata("entity:relations", relations, target)
  }
}
