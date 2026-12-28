/**
 * Results of a batch: each promise of the tuple (or array) replaced by its awaited value
 */
export type BatchResults<P extends readonly unknown[]> = { -readonly [K in keyof P]: Awaited<P[K]> }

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
export class QueriesBatcher<P extends readonly unknown[] = unknown[]> {
  private readonly queries: Promise<unknown>[]

  /**
   * @param queries - Queries to run (their types make the results' type)
   */
  constructor(queries?: readonly [...P]) {
    // The array given is kept (not copied), as before
    this.queries = (queries ?? []) as unknown as Promise<unknown>[]
    return this
  }

  /**
   * Adds a query (not part of the results' type: use the constructor for typed results)
   * @param query - Query to add
   */
  add(query: Promise<unknown>): void {
    this.queries.push(query)
  }

  /**
   * Runs every query, ignoring results (rejects on the first failure)
   */
  async execute(): Promise<void> {
    await Promise.all(this.queries)
  }

  /**
   * Runs every query and answers their results, in order (rejects on the first failure)
   * Typed from the constructor's queries; `executeAndGetResponses<T>()` still answers `T[]`.
   */
  executeAndGetResponses(): Promise<BatchResults<P>>
  executeAndGetResponses<T>(): Promise<T[]>
  async executeAndGetResponses(): Promise<unknown> {
    return await Promise.all(this.queries)
  }

  /**
   * Runs every query, waiting for all of them even when some fail
   */
  async executeSettled(): Promise<void> {
    await Promise.allSettled(this.queries)
  }
}
