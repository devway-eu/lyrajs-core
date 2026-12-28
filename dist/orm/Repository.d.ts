import { Criteria } from "../orm/Criteria.js";
import { StdObject } from "../types/index.js";
/**
 * Sort direction accepted by repository queries (normalized to ASC / DESC)
 */
export type SortOrder = "asc" | "ASC" | "desc" | "DESC";
/**
 * Pagination and ordering options for repository queries (`findBy`, `findAll`)
 * - `page` / `perPage`: positive integers. `perPage` alone means page 1; `page` requires `perPage`.
 *   Leave both out to get every row (no LIMIT).
 * - `order_by`: an entity column name (checked against the entity's `@Column` metadata, or `id`).
 * - `order`: sort direction, ASC by default. Given without `order_by`, rows are sorted by `id`.
 * @example
 * await repo.findAll({ page: 1, perPage: 20, order_by: "created_at", order: "desc" })
 * await repo.findBy({ active: true }, { order_by: "name" })
 */
export type PaginationOptions = {
    page?: number;
    perPage?: number;
    order?: SortOrder;
    order_by?: string;
};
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
export declare class Repository<T extends {
    id: number | string;
}> {
    private readonly entityClass;
    private readonly table;
    /**
     * Creates a new Repository instance
     * Extracts table name from entity metadata
     * @param {new () => T} entityClass - Entity class constructor
     */
    constructor(entityClass: new () => T);
    /**
     * Sanitizes SQL identifiers to prevent SQL injection
     * @param identifier - The identifier to sanitize
     * @returns The sanitized identifier wrapped in backticks
     */
    private sanitizeIdentifier;
    /**
     * Finds a single entity by its primary key ID
     * @param {number | string} id - Primary key value
     * @returns {Promise<T | null>} - Entity instance or null if not found
     * @example
     * const user = await userRepository.find(42)
     */
    find: (id: number | string) => Promise<T | null>;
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
    findOneBy: (constraints: Criteria<T> | Partial<T> | StdObject) => Promise<T | null>;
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
    findBy: (criteria: Criteria<T> | Partial<T> | StdObject, pagination?: false | PaginationOptions) => Promise<T[]>;
    /**
     * Retrieves all entities from the table
     * @param {false | PaginationOptions} pagination - Pagination / ordering options (page, perPage, order, order_by) or false
     * @returns {Promise<T[]>} - Array of all entities
     * @example
     * const allUsers = await userRepository.findAll()
     * const paginatedUsers = await userRepository.findAll({ page: 1, perPage: 20 })
     * const sorted = await userRepository.findAll({ order_by: "lastname" })
     */
    findAll: (pagination?: false | PaginationOptions) => Promise<T[]>;
    /**
     * Counts the rows of the table, optionally matching criteria (same criteria as `findBy`: operators, $or / $and)
     * @param {Criteria<T> | Partial<T> | StdObject} criteria - Key-value pairs for WHERE conditions; leave out to count every row
     * @returns {Promise<number>} - Number of matching rows
     * @example
     * const total = await userRepository.count()
     * const active = await userRepository.count({ active: true })
     */
    count: (criteria?: Criteria<T> | Partial<T> | StdObject) => Promise<number>;
    /**
     * Builds a WHERE clause from criteria (see Criteria: operators, $or / $and, null / undefined match nothing)
     * @param {Criteria<T> | Partial<T> | StdObject} criteria - Criteria; an empty object gives no WHERE clause
     * @returns {{ clause: string, values: StdArray }} - Clause (with a leading space, or empty) and its parameters
     * @private
     */
    private buildWhere;
    /**
     * Builds the ORDER BY / LIMIT / OFFSET part of a query from pagination options
     * `order_by` must be an entity column; `page` / `perPage` must be positive integers
     * @param {false | PaginationOptions} pagination - Pagination options or false
     * @returns {string} - SQL fragment (with a leading space, or empty)
     * @throws {Error} - On an unknown `order_by`, an invalid `order`, or a non positive integer `page` / `perPage`
     * @private
     */
    private buildPagination;
    /**
     * Normalizes a sort direction to ASC / DESC (ASC when left out)
     * @private
     */
    private normalizeOrder;
    /**
     * Checks that `order_by` names a column of the entity, and returns the column name
     * @private
     */
    private resolveOrderColumn;
    /**
     * Accepts a positive integer (or a string of digits, as read from a query string) and returns it as a number
     * @private
     */
    private toPositiveInteger;
    /**
     * Gets the list of decorated column names from entity metadata
     * Only returns properties that have the @Column() decorator
     * @returns {string[]} - Array of column names
     * @private
     */
    private getDecoratedColumnNames;
    /**
     * Primary key strategy, from the id column's @Column({ generated }):
     * - "increment": integer keys by default (AUTO_INCREMENT; an entity without a declared key too)
     * - "uuid": a UUID generated on insert when the id is missing
     * - "assigned": the app sets the id (generated: false, and non-integer keys by default)
     * @private
     */
    private primaryKeyStrategy;
    /**
     * Columns and formatted values to write (never the id): an UPDATE writes the properties the object has; an INSERT
     * leaves out the ones it leaves unset (absent or undefined), so the database applies its default or NULL
     * @private
     */
    private writeData;
    /** The id an entity carries (null when missing) */
    private idOf;
    /** UPDATE by id; answers the rows matched (null when there is nothing to write) */
    private runUpdate;
    /** INSERT (the id included when set or generated); answers the new row's id */
    private runInsert;
    /**
     * Inserts an entity, always
     * The id is written when set (fixtures, assigned keys), generated for a "uuid" key, and required for an assigned
     * key. Columns left unset are left out (database default or NULL).
     * @param {T | StdObject} entity - Entity or plain object (never a request body: copy the allowed fields)
     * @returns {Promise<T | null>} - The inserted row
     * @throws {Error} - An assigned key without an id; the driver's error otherwise (e.g. a duplicate: isUniqueViolation)
     */
    insert: (entity: T | StdObject) => Promise<T | null>;
    /**
     * Updates an entity by id, always: the properties the object has
     * @param {T | StdObject} entity - Entity or plain object with an id (never a request body: copy the allowed fields)
     * @returns {Promise<T | null>} - The row, or null when no row has that id
     * @throws {Error} - Without an id
     */
    update: (entity: T | StdObject) => Promise<T | null>;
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
    save: (entity: T | StdObject) => Promise<T | null>;
    /**
     * Deletes an entity by its primary key ID
     * @param {number | string} id - Primary key value of entity to delete
     * @returns {Promise<void>}
     * @example
     * await userRepository.delete(42)
     */
    delete: (id: number | string) => Promise<void>;
}
