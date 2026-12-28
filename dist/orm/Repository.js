import { randomUUID } from "node:crypto";
import { compileCriteria } from "../orm/Criteria.js";
import { db } from "../orm/Database.js";
import { DataFormatter } from "../orm/DataFormatter.js";
import { hydrateEntity } from "../orm/Hydrator.js";
import { isUniqueViolation } from "../orm/uniqueViolation.js";
/** Column types of an auto-increment primary key by default */
const INTEGER_TYPES = new Set(["tinyint", "smallint", "mediumint", "int", "integer", "bigint"]);
/**
 * Repository class
 * Generic repository for database CRUD operations
 * Provides type-safe database access with automatic entity mapping
 * Implements SQL injection prevention through identifier sanitization and parameterized queries
 * @template T - Entity type that extends {id: number | string}
 * @example
 * class UserRepository extends Repository<User> {
 *   constructor() {
 *     super(User)
 *   }
 * }
 * const userRepo = new UserRepository()
 * const user = await userRepo.find(1)
 */
export class Repository {
    /**
     * Creates a new Repository instance
     * Extracts table name from entity metadata
     * @param {new () => T} entityClass - Entity class constructor
     */
    constructor(entityClass) {
        /**
         * Finds a single entity by its primary key ID
         * @param {number | string} id - Primary key value
         * @returns {Promise<T | null>} - Entity instance or null if not found
         * @example
         * const user = await userRepository.find(42)
         */
        this.find = async (id) => {
            const safeTable = this.sanitizeIdentifier(this.table);
            const [rows, fields] = await db.query(`SELECT * FROM ${safeTable} WHERE id = ?`, [id]);
            const arrRows = rows;
            return arrRows.length === 0 ? null : hydrateEntity(this.entityClass, arrRows[0], fields);
        };
        /**
         * Finds a single entity matching the given criteria (same criteria as findBy: operators, $or / $and)
         * Returns first match if multiple results exist
         * A plain null / undefined value matches nothing (see Criteria): use { $eq: null } for IS NULL
         * @param {Criteria<T> | Partial<T> | StdObject} constraints - Criteria for the WHERE clause
         * @returns {Promise<T | null>} - First matching entity or null
         * @throws {Error} - If no criteria provided, or on invalid criteria
         * @example
         * const user = await userRepository.findOneBy({ email: 'user@example.com' })
         * const active = await sessionRepository.findOneBy({ identifier, revoked_at: { $eq: null } })
         */
        this.findOneBy = async (constraints) => {
            if (Object.keys(constraints).length === 0) {
                throw new Error("findOneBy requires at least one constraint");
            }
            const safeTable = this.sanitizeIdentifier(this.table);
            const { clause, values } = this.buildWhere(constraints);
            const [rows, fields] = await db.query(`SELECT * FROM ${safeTable}${clause} LIMIT 1`, values);
            const arrRows = rows;
            return arrRows.length === 0 ? null : hydrateEntity(this.entityClass, arrRows[0], fields);
        };
        /**
         * Finds all entities matching the given criteria
         * Keys are AND-joined; values are plain values (equality) or operators ($eq, $ne, $gt, $gte, $lt, $lte, $like,
         * $notLike, $in, $nin), with $or / $and groups (see Criteria)
         * A plain null / undefined value matches nothing (see Criteria): use { $eq: null } for IS NULL
         * @param {Criteria<T> | Partial<T> | StdObject} criteria - Criteria for the WHERE clause
         * @param {false | PaginationOptions} pagination - Pagination / ordering options (page, perPage, order, order_by) or false
         * @returns {Promise<T[]>} - Array of matching entities
         * @throws {Error} - If no criteria provided
         * @example
         * const activeUsers = await userRepository.findBy({ active: true, role: 'admin' })
         * const books = await bookRepository.findBy({ id: { $in: ids }, deleted_at: { $eq: null } })
         * const paginatedUsers = await userRepository.findBy({ active: true }, { page: 2, perPage: 10 })
         * const newest = await userRepository.findBy({ active: true }, { perPage: 5, order_by: "created_at", order: "desc" })
         */
        this.findBy = async (criteria, pagination = false) => {
            if (Object.keys(criteria).length === 0) {
                throw new Error("findBy requires at least one constraint");
            }
            const safeTable = this.sanitizeIdentifier(this.table);
            const { clause, values } = this.buildWhere(criteria);
            const query = `SELECT * FROM ${safeTable}${clause}${this.buildPagination(pagination)}`;
            const [rows, fields] = await db.query(query, values);
            return rows.map((row) => hydrateEntity(this.entityClass, row, fields));
        };
        /**
         * Retrieves all entities from the table
         * @param {false | PaginationOptions} pagination - Pagination / ordering options (page, perPage, order, order_by) or false
         * @returns {Promise<T[]>} - Array of all entities
         * @example
         * const allUsers = await userRepository.findAll()
         * const paginatedUsers = await userRepository.findAll({ page: 1, perPage: 20 })
         * const sorted = await userRepository.findAll({ order_by: "lastname" })
         */
        this.findAll = async (pagination = false) => {
            const safeTable = this.sanitizeIdentifier(this.table);
            const query = `SELECT * FROM ${safeTable}${this.buildPagination(pagination)}`;
            const [rows, fields] = await db.query(query, []);
            return rows.map((row) => hydrateEntity(this.entityClass, row, fields));
        };
        /**
         * Counts the rows of the table, optionally matching criteria (same criteria as `findBy`: operators, $or / $and)
         * @param {Criteria<T> | Partial<T> | StdObject} criteria - Key-value pairs for WHERE conditions; leave out to count every row
         * @returns {Promise<number>} - Number of matching rows
         * @example
         * const total = await userRepository.count()
         * const active = await userRepository.count({ active: true })
         */
        this.count = async (criteria = {}) => {
            const safeTable = this.sanitizeIdentifier(this.table);
            const { clause, values } = this.buildWhere(criteria);
            const [rows] = await db.query(`SELECT COUNT(*) AS \`count\` FROM ${safeTable}${clause}`, values);
            const arrRows = rows;
            return arrRows.length === 0 ? 0 : Number(arrRows[0].count);
        };
        /**
         * Inserts an entity, always
         * The id is written when set (fixtures, assigned keys), generated for a "uuid" key, and required for an assigned
         * key. Columns left unset are left out (database default or NULL).
         * @param {T | StdObject} entity - Entity or plain object (never a request body: copy the allowed fields)
         * @returns {Promise<T | null>} - The inserted row
         * @throws {Error} - An assigned key without an id; the driver's error otherwise (e.g. a duplicate: isUniqueViolation)
         */
        this.insert = async (entity) => {
            return await this.find(await this.runInsert(entity));
        };
        /**
         * Updates an entity by id, always: the properties the object has
         * @param {T | StdObject} entity - Entity or plain object with an id (never a request body: copy the allowed fields)
         * @returns {Promise<T | null>} - The row, or null when no row has that id
         * @throws {Error} - Without an id
         */
        this.update = async (entity) => {
            const id = this.idOf(entity);
            if (id === null)
                throw new Error(`${this.entityClass.name}.update() needs the id of the row to update`);
            await this.runUpdate(entity, id);
            return await this.find(id);
        };
        /**
         * Saves an entity: insert or update, decided by the primary key strategy (see @Column({ generated }))
         * - auto-increment key (integer keys by default): an id means UPDATE, no id INSERT
         * - "uuid" key: no id: INSERT with a generated UUID
         * - assigned key: no id: refused
         * - "uuid" or assigned key with an id: UPDATE by id, then INSERT if no row matched. Never touches another row: a
         *   clash on another unique key is thrown as is. A primary-key clash on that INSERT means the row exists (a
         *   concurrent insert, or FOUND_ROWS off and identical values): one more UPDATE, never a loop.
         * Values are formatted from the column metadata; only @Column properties are written. On INSERT, a column left
         * unset is left out (database default or NULL); an UPDATE writes only the properties the object has.
         * **Never save a request body directly** (`save(req.body)`, `save({ ...data })`): every column it carries is
         * written, so a client could set `role`, `is_verified`, `id`... Copy the allowed fields only.
         * @param {T | StdObject} entity - Entity to save
         * @returns {Promise<T | null>} - The saved row (null when an update found no row)
         * @example
         * const user = new User({ name: 'John', email: 'john@example.com' })
         * const savedUser = await userRepository.save(user) // INSERT
         * savedUser.name = 'Jane'
         * const updatedUser = await userRepository.save(savedUser) // UPDATE
         */
        this.save = async (entity) => {
            const strategy = this.primaryKeyStrategy();
            if (strategy === "increment") {
                // Today's rule: an id means update
                return entity.id ? await this.update(entity) : await this.insert(entity);
            }
            const id = this.idOf(entity);
            if (id === null)
                return await this.insert(entity); // "uuid": generated; assigned: refused
            // Upsert without touching another row: UPDATE by id, INSERT if nothing matched
            const matched = await this.runUpdate(entity, id);
            if (matched !== null && matched > 0)
                return await this.find(id);
            try {
                await this.runInsert(entity);
            }
            catch (error) {
                if (!isUniqueViolation(error, "PRIMARY"))
                    throw error;
                // The row exists (a concurrent insert, or FOUND_ROWS off and identical values): update it once, never loop
                await this.runUpdate(entity, id);
            }
            return await this.find(id);
        };
        /**
         * Deletes an entity by its primary key ID
         * @param {number | string} id - Primary key value of entity to delete
         * @returns {Promise<void>}
         * @example
         * await userRepository.delete(42)
         */
        this.delete = async (id) => {
            const safeTable = this.sanitizeIdentifier(this.table);
            await db.query(`DELETE FROM ${safeTable} WHERE id = ?`, [id]);
        };
        this.entityClass = entityClass;
        this.table = Reflect.getMetadata("entity:table", this.entityClass);
        return this;
    }
    /**
     * Sanitizes SQL identifiers to prevent SQL injection
     * @param identifier - The identifier to sanitize
     * @returns The sanitized identifier wrapped in backticks
     */
    sanitizeIdentifier(identifier) {
        // Only allow valid SQL identifiers
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(identifier)) {
            throw new Error(`Invalid SQL identifier: ${identifier}`);
        }
        return `\`${identifier}\``;
    }
    /**
     * Builds a WHERE clause from criteria (see Criteria: operators, $or / $and, null / undefined match nothing)
     * @param {Criteria<T> | Partial<T> | StdObject} criteria - Criteria; an empty object gives no WHERE clause
     * @returns {{ clause: string, values: StdArray }} - Clause (with a leading space, or empty) and its parameters
     * @private
     */
    buildWhere(criteria) {
        const { sql, params } = compileCriteria(criteria, (name) => this.sanitizeIdentifier(name));
        return sql === "" ? { clause: "", values: [] } : { clause: ` WHERE ${sql}`, values: params };
    }
    /**
     * Builds the ORDER BY / LIMIT / OFFSET part of a query from pagination options
     * `order_by` must be an entity column; `page` / `perPage` must be positive integers
     * @param {false | PaginationOptions} pagination - Pagination options or false
     * @returns {string} - SQL fragment (with a leading space, or empty)
     * @throws {Error} - On an unknown `order_by`, an invalid `order`, or a non positive integer `page` / `perPage`
     * @private
     */
    buildPagination(pagination) {
        if (pagination === false || pagination === undefined || pagination === null)
            return "";
        if (typeof pagination !== "object") {
            throw new Error("Pagination options must be an object or false");
        }
        let sql = "";
        const { order, order_by: orderBy } = pagination;
        if (order !== undefined || orderBy !== undefined) {
            const direction = this.normalizeOrder(order);
            const column = orderBy === undefined ? "id" : this.resolveOrderColumn(orderBy);
            sql += ` ORDER BY ${this.sanitizeIdentifier(column)} ${direction}`;
            // Tie-breaker so that pages are stable when the sort column has duplicates
            if (column !== "id")
                sql += `, \`id\` ${direction}`;
        }
        const { page, perPage } = pagination;
        if (page !== undefined || perPage !== undefined) {
            if (perPage === undefined) {
                throw new Error("Pagination: perPage is required when page is set");
            }
            const safePerPage = this.toPositiveInteger(perPage, "perPage");
            const safePage = page === undefined ? 1 : this.toPositiveInteger(page, "page");
            sql += ` LIMIT ${safePerPage} OFFSET ${(safePage - 1) * safePerPage}`;
        }
        return sql;
    }
    /**
     * Normalizes a sort direction to ASC / DESC (ASC when left out)
     * @private
     */
    normalizeOrder(order) {
        if (order === undefined)
            return "ASC";
        if (typeof order === "string") {
            const upper = order.toUpperCase();
            if (upper === "ASC" || upper === "DESC")
                return upper;
        }
        throw new Error(`Invalid order "${String(order)}": expected "asc" or "desc"`);
    }
    /**
     * Checks that `order_by` names a column of the entity, and returns the column name
     * @private
     */
    resolveOrderColumn(orderBy) {
        if (typeof orderBy === "string") {
            const columns = this.getDecoratedColumnNames();
            if (orderBy === "id" || columns.includes(orderBy))
                return orderBy;
        }
        throw new Error(`Invalid order_by "${String(orderBy)}": not a column of entity ${this.entityClass.name}`);
    }
    /**
     * Accepts a positive integer (or a string of digits, as read from a query string) and returns it as a number
     * @private
     */
    toPositiveInteger(value, name) {
        const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
        if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 1) {
            throw new Error(`Pagination: ${name} must be a positive integer, got ${JSON.stringify(value)}`);
        }
        return parsed;
    }
    /**
     * Gets the list of decorated column names from entity metadata
     * Only returns properties that have the @Column() decorator
     * @returns {string[]} - Array of column names
     * @private
     */
    getDecoratedColumnNames() {
        // Note: Column decorator stores metadata on the prototype, not the constructor
        const columnMetadata = Reflect.getMetadata("entity:columns", this.entityClass.prototype) || [];
        return columnMetadata.map((col) => col.name);
    }
    /**
     * Primary key strategy, from the id column's @Column({ generated }):
     * - "increment": integer keys by default (AUTO_INCREMENT; an entity without a declared key too)
     * - "uuid": a UUID generated on insert when the id is missing
     * - "assigned": the app sets the id (generated: false, and non-integer keys by default)
     * @private
     */
    primaryKeyStrategy() {
        const columns = Reflect.getMetadata("entity:columns", this.entityClass.prototype) || [];
        const pk = columns.find((c) => c.pk === true);
        if (!pk)
            return "increment";
        if (pk.generated === "uuid")
            return "uuid";
        if (pk.generated === false)
            return "assigned";
        if (pk.generated === "increment")
            return "increment";
        return INTEGER_TYPES.has(String(pk.type).toLowerCase()) ? "increment" : "assigned";
    }
    /**
     * Columns and formatted values to write (never the id): an UPDATE writes the properties the object has; an INSERT
     * leaves out the ones it leaves unset (absent or undefined), so the database applies its default or NULL
     * @private
     */
    writeData(entity, forInsert) {
        // Own properties given (a plain object only has the keys it was given) and set (not undefined), read before
        // formatting: the formatter turns undefined into null
        const given = new Set(Object.keys(entity));
        const set = new Set(Object.keys(entity).filter((key) => entity[key] !== undefined));
        // The repository's entity class: a plain object is formatted like an instance (F25)
        const formatted = DataFormatter.getFormattedEntityData(entity, this.entityClass);
        const columns = this.getDecoratedColumnNames().filter((col) => col !== "id" && formatted.hasOwnProperty(col) && given.has(col) && (!forInsert || set.has(col)));
        return { columns, values: columns.map((col) => formatted[col]) };
    }
    /** The id an entity carries (null when missing) */
    idOf(entity) {
        const id = entity.id;
        return id === undefined || id === null || id === "" ? null : id;
    }
    /** UPDATE by id; answers the rows matched (null when there is nothing to write) */
    async runUpdate(entity, id) {
        var _a;
        const { columns, values } = this.writeData(entity, false);
        if (columns.length === 0)
            return null;
        const safeTable = this.sanitizeIdentifier(this.table);
        const updates = columns.map((col) => `${this.sanitizeIdentifier(col)} = ?`).join(", ");
        const [result] = await db.query(`UPDATE ${safeTable} SET ${updates} WHERE id = ?`, [...values, id]);
        return Number((_a = result === null || result === void 0 ? void 0 : result.affectedRows) !== null && _a !== void 0 ? _a : 0);
    }
    /** INSERT (the id included when set or generated); answers the new row's id */
    async runInsert(entity) {
        const strategy = this.primaryKeyStrategy();
        let id = this.idOf(entity);
        if (id === null && strategy === "uuid")
            id = randomUUID();
        if (id === null && strategy === "assigned") {
            throw new Error(`${this.entityClass.name}: the primary key "id" is assigned by the app (no generated strategy): set it before ` +
                `inserting, or declare @Column({ generated: "uuid" })`);
        }
        const { columns, values } = this.writeData(entity, true);
        const names = id === null ? columns : ["id", ...columns];
        const params = id === null ? values : [id, ...values];
        const safeTable = this.sanitizeIdentifier(this.table);
        const placeholders = names.map(() => "?").join(", ");
        const [result] = await db.query(`INSERT INTO ${safeTable} (${names.map((n) => this.sanitizeIdentifier(n)).join(", ")}) VALUES (${placeholders})`, params);
        return id !== null && id !== void 0 ? id : result.insertId;
    }
}
//# sourceMappingURL=Repository.js.map