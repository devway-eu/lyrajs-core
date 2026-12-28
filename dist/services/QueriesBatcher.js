/**
 * QueriesBatcher class
 * Runs several queries (promises) in parallel
 * The results are typed from the promises given to the constructor: a literal array gives a tuple, a spread array
 * an array of its element type. Promises added later with add() are not part of that type.
 * @example
 * const [quota, workQuota] = await new QueriesBatcher([
 *   quotaRepository.findOneBy({ user: user.id }),
 *   workQuotaRepository.findOneBy({ user: user.id })
 * ]).executeAndGetResponses() // [UserQuota | null, WorkQuota | null]
 *
 * const shelves = await new QueriesBatcher([...user.shelves.map((s) => s.with("books"))]).executeAndGetResponses() // Shelf[]
 */
export class QueriesBatcher {
    /**
     * @param queries - Queries to run (their types make the results' type)
     */
    constructor(queries) {
        // The array given is kept (not copied), as before
        this.queries = (queries !== null && queries !== void 0 ? queries : []);
        return this;
    }
    /**
     * Adds a query (not part of the results' type: use the constructor for typed results)
     * @param query - Query to add
     */
    add(query) {
        this.queries.push(query);
    }
    /**
     * Runs every query, ignoring results (rejects on the first failure)
     */
    async execute() {
        await Promise.all(this.queries);
    }
    async executeAndGetResponses() {
        return await Promise.all(this.queries);
    }
    /**
     * Runs every query, waiting for all of them even when some fail
     */
    async executeSettled() {
        await Promise.allSettled(this.queries);
    }
}
//# sourceMappingURL=QueriesBatcher.js.map