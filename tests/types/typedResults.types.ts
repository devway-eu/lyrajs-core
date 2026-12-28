/**
 * Type-level tests (I8 / I9), checked by tests/TypedResults.test.ts with `tsc -p tests/types`.
 * Never run: each line must compile, each @ts-expect-error must be an error.
 */
import { LyraConsole } from "@/core/console/LyraConsole"
import type { Json, JsonValue } from "@/core/orm/Json"
import { QueryBuilder } from "@/core/orm/QueryBuilder"
import { QueriesBatcher } from "@/core/services/QueriesBatcher"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const assertType = <_T extends true>() => {}

type Quota = { id: number; used: number }
declare const quota: Promise<Quota | null>
declare const count: Promise<number>
declare const shelves: { id: number }[]
declare const loadShelf: (s: { id: number }) => Promise<{ id: number; books: string[] }>

export async function queriesBatcher() {
  // A literal array: a tuple of the awaited results
  const [q, n] = await new QueriesBatcher([quota, count]).executeAndGetResponses()
  assertType<Equal<typeof q, Quota | null>>()
  assertType<Equal<typeof n, number>>()

  // A spread array: an array of the awaited element type
  const loaded = await new QueriesBatcher([...shelves.map(loadShelf)]).executeAndGetResponses()
  assertType<Equal<typeof loaded, { id: number; books: string[] }[]>>()
  loaded.map((s) => s.books.length)

  // No queries given (add() later): unknown[] as before
  const empty = new QueriesBatcher()
  empty.add(count)
  assertType<Equal<Awaited<ReturnType<typeof empty.executeAndGetResponses>>, unknown[]>>()

  // The explicit generic of before still works
  const explicit = await new QueriesBatcher([quota]).executeAndGetResponses<string>()
  assertType<Equal<typeof explicit, string[]>>()
}

export async function queryBuilderExecute() {
  // Destructuring needs no cast; the rows are unknown until typed
  const [rows] = await new QueryBuilder().raw("SELECT 1", []).execute()
  assertType<Equal<typeof rows, unknown>>()
  // @ts-expect-error unknown rows can't be used untyped
  rows.map(() => 1)

  // Existing casts keep compiling
  const cast = rows as { id: number }[]
  cast.map((r) => r.id)

  // Typed with execute<R>() or fetch<T>()
  const [typed] = await new QueryBuilder().raw("SELECT 1", []).execute<{ id: number }[]>()
  assertType<Equal<typeof typed, { id: number }[]>>()
  const fetched = await new QueryBuilder().raw("SELECT 1", []).fetch<{ id: number }>()
  assertType<Equal<typeof fetched, { id: number }[]>>()
}

export function jsonTypes() {
  type ExportSettings = { format: "pdf" | "epub"; chapters: number[] }
  const settings: Json<ExportSettings> = { format: "pdf", chapters: [1, 2] }
  assertType<Equal<Json<ExportSettings>, ExportSettings>>()

  const anything: Json = { a: [1, "x", null, { b: true }] }
  const alsoJson: JsonValue = "text"
  // @ts-expect-error functions are not JSON
  const notJson: JsonValue = () => 1
  // @ts-expect-error undefined is not JSON
  const notJson2: JsonValue = undefined
  return [settings, anything, alsoJson, notJson, notJson2]
}

export function lyraConsole(error: unknown) {
  LyraConsole.error("Failed:", error)
  LyraConsole.warn("Context", { id: 1 }, 42)
  LyraConsole.info(new Error("boom"))
  LyraConsole.log("still", "strings")
}
