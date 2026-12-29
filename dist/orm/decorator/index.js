import "reflect-metadata";
import { registerJsonColumnEntity } from "../../orm/jsonColumns.js";
/**
 * Marks a class as an entity (table named after the class, lowercased)
 * @param {TableOptions} [options] - Composite indexes, built into migrations
 * @example
 * @Table({ unique: [["requester", "addressee"]] })
 * export class Contact extends Entity<Contact> { ... }
 */
export function Table(options = {}) {
    return (target) => {
        var _a, _b;
        const tableName = Reflect.getMetadata("entity:table", target) || target.name.toLowerCase();
        Reflect.defineMetadata("entity:table", tableName, target);
        const declared = [
            ...((_a = options === null || options === void 0 ? void 0 : options.unique) !== null && _a !== void 0 ? _a : []).map((declaration) => ({ declaration, unique: true })),
            ...((_b = options === null || options === void 0 ? void 0 : options.indexes) !== null && _b !== void 0 ? _b : []).map((declaration) => ({ declaration, unique: false }))
        ];
        Reflect.defineMetadata("entity:indexes", declared, target);
    };
}
export function Column(config) {
    return (target, propertyKey) => {
        var _a;
        const columns = (_a = Reflect.getMetadata("entity:columns", target)) !== null && _a !== void 0 ? _a : [];
        columns.push({ name: propertyKey, ...config });
        Reflect.defineMetadata("entity:columns", columns, target);
        // Raw query rows decode JSON columns from this registry (MariaDB sends them as text)
        if (String(config === null || config === void 0 ? void 0 : config.type).toLowerCase() === "json") {
            registerJsonColumnEntity(target.constructor);
        }
    };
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
export function Relation(config) {
    return (target, propertyKey) => {
        var _a;
        const relations = (_a = Reflect.getMetadata("entity:relations", target)) !== null && _a !== void 0 ? _a : {};
        relations[propertyKey] = config;
        Reflect.defineMetadata("entity:relations", relations, target);
    };
}
//# sourceMappingURL=index.js.map